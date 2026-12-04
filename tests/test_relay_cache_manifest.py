from pathlib import Path
import unittest

from backend.local.http import access_proxy
from tools import relay_cache_manifest


def _nginx_config(*, omit_alias_for: str | None = None) -> str:
    lines = [
        "server {",
        "    location / {",
        "        proxy_pass http://127.0.0.1:14183;",
        '        proxy_set_header X-VSummary-Cache-Redirect "";',
        "    }",
    ]
    for preview in access_proxy.CACHED_MEDIA_MANIFEST:
        lines.extend(
            [
                f"    location = {preview.media_path} {{",
                "        proxy_pass http://127.0.0.1:14183;",
                "        proxy_set_header X-VSummary-Cache-Redirect "
                f"{preview.internal_path};",
                "    }",
            ]
        )
    for preview in access_proxy.CACHED_MEDIA_MANIFEST:
        lines.append(f"    location = {preview.internal_path} {{")
        lines.append("        internal;")
        if preview.media_path != omit_alias_for:
            filename = Path(preview.internal_path).name
            lines.append(f"        alias /var/lib/vsummary-relay/cache/{filename};")
        lines.append("    }")
    lines.append("}")
    return "\n".join(lines) + "\n"


class RelayCacheManifestTests(unittest.TestCase):
    def test_manifest_config_is_valid(self):
        relay_cache_manifest.validate_nginx_config(_nginx_config())

    def test_missing_alias_fails_manifest_validation(self):
        preview = access_proxy.CACHED_MEDIA_MANIFEST[-1]
        with self.assertRaisesRegex(
            relay_cache_manifest.RelayCacheManifestError,
            "Expected exactly one active top-level 'alias'",
        ):
            relay_cache_manifest.validate_nginx_config(
                _nginx_config(omit_alias_for=preview.media_path)
            )

    def test_comment_masked_internal_fails_manifest_validation(self):
        config = _nginx_config().replace(
            "        internal;\n",
            "        # internal;\n",
            1,
        )
        with self.assertRaisesRegex(
            relay_cache_manifest.RelayCacheManifestError,
            "Expected exactly one active top-level 'internal;'",
        ):
            relay_cache_manifest.validate_nginx_config(config)

    def test_comment_masked_proxy_pass_fails_manifest_validation(self):
        preview = access_proxy.CACHED_MEDIA_MANIFEST[-1]
        config = _nginx_config().replace(
            f"    location = {preview.media_path} {{\n"
            "        proxy_pass http://127.0.0.1:14183;",
            f"    location = {preview.media_path} {{\n"
            "        # proxy_pass http://127.0.0.1:14183;",
            1,
        )
        with self.assertRaisesRegex(
            relay_cache_manifest.RelayCacheManifestError,
            "Expected exactly one active top-level 'proxy_pass'",
        ):
            relay_cache_manifest.validate_nginx_config(config)

    def test_comment_masked_alias_fails_manifest_validation(self):
        config = _nginx_config().replace(
            "        alias /var/lib/vsummary-relay/cache/",
            "        # alias /var/lib/vsummary-relay/cache/",
            1,
        )
        with self.assertRaisesRegex(
            relay_cache_manifest.RelayCacheManifestError,
            "Expected exactly one active top-level 'alias'",
        ):
            relay_cache_manifest.validate_nginx_config(config)

    def test_extra_media_location_fails_manifest_validation(self):
        config = _nginx_config().replace(
            "server {\n",
            "server {\n"
            "    location = /api/videos/s/v/preview {\n"
            "        return 404;\n"
            "    }\n",
            1,
        )
        with self.assertRaisesRegex(
            relay_cache_manifest.RelayCacheManifestError,
            "Nginx media locations differ",
        ):
            relay_cache_manifest.validate_nginx_config(config)


if __name__ == "__main__":
    unittest.main()
