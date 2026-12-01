import base64
from contextlib import ExitStack
import ctypes
from ctypes import wintypes
from pathlib import Path
import unittest
from unittest.mock import Mock, call, patch

from backend.local.persistence import local_credentials
from backend.local.persistence.local_credentials import LocalCredentialError


class LocalCredentialDpapiTests(unittest.TestCase):
    def setUp(self):
        self.patches = ExitStack()
        self.addCleanup(self.patches.close)
        self.crypt32 = Mock()
        self.kernel32 = Mock()
        libraries = {"crypt32.dll": self.crypt32, "kernel32.dll": self.kernel32}
        self.loader = self.patches.enter_context(patch.object(local_credentials.ctypes, "WinDLL", create=True,
            side_effect=lambda name, **_kwargs: libraries[name]))
        self.last_error = self.patches.enter_context(patch.object(local_credentials.ctypes, "get_last_error",
            create=True, return_value=13))
        self.patches.enter_context(patch.object(local_credentials, "_require_windows"))
        self.patches.enter_context(patch.object(local_credentials.sys, "platform", "win32"))
        self.write = self.patches.enter_context(patch.object(local_credentials, "atomic_write_text"))
        self.buffers = []
        self.path = Path(__file__).resolve().parents[1] / ".cache/test-temp/mock-local-credentials.dpapi"

    def provide_output(self, output, *, expected_input=None):
        def complete(*arguments):
            if expected_input is not None:
                source = ctypes.cast(arguments[0], ctypes.POINTER(local_credentials._DataBlob)).contents
                self.assertEqual(ctypes.string_at(source.pbData, source.cbData), expected_input)
            buffer = ctypes.create_string_buffer(output)
            self.buffers.append(buffer)
            result = ctypes.cast(arguments[-1], ctypes.POINTER(local_credentials._DataBlob)).contents
            result.cbData = len(output)
            result.pbData = ctypes.cast(buffer, ctypes.POINTER(ctypes.c_byte))
            return True
        return complete

    def test_loader_enables_error_capture_and_declares_both_dpapi_signatures(self):
        result = local_credentials._load_crypt32()
        self.assertIs(result, self.crypt32)
        self.loader.assert_called_once_with("crypt32.dll", use_last_error=True)
        blob_pointer = ctypes.POINTER(local_credentials._DataBlob)
        self.assertEqual(self.crypt32.CryptProtectData.argtypes,
            [blob_pointer, wintypes.LPCWSTR, blob_pointer, ctypes.c_void_p, ctypes.c_void_p,
                wintypes.DWORD, blob_pointer])
        self.assertEqual(self.crypt32.CryptUnprotectData.argtypes,
            [blob_pointer, ctypes.POINTER(wintypes.LPWSTR), blob_pointer, ctypes.c_void_p, ctypes.c_void_p,
                wintypes.DWORD, blob_pointer])
        self.assertIs(self.crypt32.CryptProtectData.restype, wintypes.BOOL)
        self.assertIs(self.crypt32.CryptUnprotectData.restype, wintypes.BOOL)

    def test_protect_reports_the_captured_native_error_without_freeing_an_unowned_buffer(self):
        self.crypt32.CryptProtectData.return_value = False
        for error_code in (13, 2148073483):
            with self.subTest(error_code=error_code):
                self.last_error.return_value = error_code
                with self.assertRaisesRegex(LocalCredentialError, f"^Windows DPAPI encryption failed: {error_code}$"):
                    local_credentials._protect(b"test-only-private-value")
        self.assertEqual(self.last_error.call_count, 2)
        self.assertEqual(self.loader.call_args_list, [call("crypt32.dll", use_last_error=True)] * 2)
        self.kernel32.LocalFree.assert_not_called()
        self.write.assert_not_called()

    def test_unprotect_reports_the_captured_native_error_without_freeing_an_unowned_buffer(self):
        self.crypt32.CryptUnprotectData.return_value = False
        for error_code in (13, 2148073483):
            with self.subTest(error_code=error_code):
                self.last_error.return_value = error_code
                with self.assertRaisesRegex(LocalCredentialError, f"^Windows DPAPI decryption failed: {error_code}$"):
                    local_credentials._unprotect(b"test-only-encrypted-value")
        self.assertEqual(self.last_error.call_count, 2)
        self.assertEqual(self.loader.call_args_list, [call("crypt32.dll", use_last_error=True)] * 2)
        self.kernel32.LocalFree.assert_not_called()
        self.write.assert_not_called()

    def test_protect_preserves_binary_input_user_scope_and_releases_native_output(self):
        original = b"test-only\x00input"
        encrypted = b"encrypted\x00bytes\xff"
        self.crypt32.CryptProtectData.side_effect = self.provide_output(encrypted, expected_input=original)
        self.assertEqual(local_credentials._protect(original), encrypted)
        arguments = self.crypt32.CryptProtectData.call_args.args
        self.assertEqual(arguments[1], "VSummary local MySQL password")
        self.assertEqual(arguments[2:6], (None, None, None, local_credentials.CRYPTPROTECT_UI_FORBIDDEN))
        self.kernel32.LocalFree.assert_called_once()
        self.assertEqual(self.kernel32.LocalFree.argtypes, [ctypes.c_void_p])
        self.assertIs(self.kernel32.LocalFree.restype, ctypes.c_void_p)
        freed = self.kernel32.LocalFree.call_args.args[0]
        self.assertEqual(ctypes.cast(freed, ctypes.c_void_p).value, ctypes.addressof(self.buffers[0]))
        self.assertEqual(self.loader.call_args_list,
            [call("crypt32.dll", use_last_error=True), call("kernel32.dll", use_last_error=True)])
        self.last_error.assert_not_called()

    def test_unprotect_preserves_binary_output_and_releases_native_buffer_once(self):
        encrypted = b"test-only\x00ciphertext"
        original = b"original\x00bytes\xff"
        self.crypt32.CryptUnprotectData.side_effect = self.provide_output(original, expected_input=encrypted)
        self.assertEqual(local_credentials._unprotect(encrypted), original)
        arguments = self.crypt32.CryptUnprotectData.call_args.args
        self.assertEqual(arguments[1:6], (None, None, None, None, local_credentials.CRYPTPROTECT_UI_FORBIDDEN))
        self.kernel32.LocalFree.assert_called_once()
        freed = self.kernel32.LocalFree.call_args.args[0]
        self.assertEqual(ctypes.cast(freed, ctypes.c_void_p).value, ctypes.addressof(self.buffers[0]))
        self.last_error.assert_not_called()

    def test_native_output_is_freed_even_when_copying_raises(self):
        for operation, native in ((local_credentials._protect, self.crypt32.CryptProtectData),
                (local_credentials._unprotect, self.crypt32.CryptUnprotectData)):
            with self.subTest(operation=operation.__name__):
                self.kernel32.LocalFree.reset_mock()
                native.side_effect = self.provide_output(b"test-only-result")
                with patch.object(local_credentials.ctypes, "string_at", side_effect=MemoryError("copy failed")):
                    with self.assertRaisesRegex(MemoryError, "copy failed"):
                        operation(b"test-only-input")
                self.kernel32.LocalFree.assert_called_once()

    def test_null_output_pointer_is_not_freed(self):
        local_credentials._free_dpapi_buffer(ctypes.POINTER(ctypes.c_byte)())
        self.loader.assert_not_called()
        self.kernel32.LocalFree.assert_not_called()

    def test_failed_protection_never_writes_or_downgrades_credentials(self):
        self.crypt32.CryptProtectData.return_value = False
        with self.assertRaisesRegex(LocalCredentialError, "encryption failed: 13"):
            local_credentials.save_local_mysql_password(self.path, "test-only-password")
        self.write.assert_not_called()
        self.crypt32.CryptUnprotectData.assert_not_called()

    def test_saved_credentials_remain_base64_of_dpapi_output(self):
        encrypted = b"test-only-protected\x00value"
        self.crypt32.CryptProtectData.side_effect = self.provide_output(encrypted)
        local_credentials.save_local_mysql_password(self.path, "test-only-password")
        self.write.assert_called_once_with(self.path, base64.b64encode(encrypted).decode("ascii") + "\n")
        self.kernel32.LocalFree.assert_called_once()

    def test_failed_loading_keeps_native_error_and_never_rewrites_credentials(self):
        encrypted = b"test-only-protected-value"
        self.crypt32.CryptUnprotectData.return_value = False
        with (patch.object(Path, "is_file", return_value=True),
                patch.object(Path, "read_text", return_value=base64.b64encode(encrypted).decode("ascii"))):
            with self.assertRaisesRegex(LocalCredentialError, "^Windows DPAPI decryption failed: 13$"):
                local_credentials.load_local_mysql_password(self.path)
        self.write.assert_not_called()
        self.crypt32.CryptProtectData.assert_not_called()

    def test_invalid_base64_is_rejected_before_native_decryption(self):
        with patch.object(Path, "is_file", return_value=True), patch.object(Path, "read_text", return_value="not-base64!"):
            with self.assertRaisesRegex(LocalCredentialError, "credentials are invalid"):
                local_credentials.load_local_mysql_password(self.path)
        self.loader.assert_not_called()
        self.write.assert_not_called()

    def test_invalid_utf8_keeps_decode_cause_and_frees_native_buffer(self):
        self.crypt32.CryptUnprotectData.side_effect = self.provide_output(b"\xff")
        with (patch.object(Path, "is_file", return_value=True),
                patch.object(Path, "read_text", return_value=base64.b64encode(b"test-only-encrypted").decode("ascii"))):
            with self.assertRaisesRegex(LocalCredentialError, "credentials contain invalid text") as raised:
                local_credentials.load_local_mysql_password(self.path)
        self.assertIsInstance(raised.exception.__cause__, UnicodeDecodeError)
        self.kernel32.LocalFree.assert_called_once()
        self.write.assert_not_called()


if __name__ == "__main__":
    unittest.main()
