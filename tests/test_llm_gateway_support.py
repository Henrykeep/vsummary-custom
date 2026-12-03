"""Tests for the leaf helpers extracted from ``litellm_gateway``."""

import socket
import unittest
from urllib.error import URLError

from backend.shared.llm import gateway_support


class ExceptionChainTests(unittest.TestCase):
    def test_cyclic_cause_chain_terminates(self):
        first = RuntimeError("first")
        second = RuntimeError("second")
        first.__cause__ = second
        second.__cause__ = first

        chain = list(gateway_support._exception_chain(first))

        self.assertEqual(chain, [first, second])

    def test_url_error_reason_is_traversed(self):
        reason = socket.gaierror(socket.EAI_AGAIN, "temporary failure")
        error = URLError(reason)

        chain = list(gateway_support._exception_chain(error))

        self.assertEqual(chain, [error, reason])
        self.assertTrue(gateway_support._is_transient_network_error(error))
        self.assertFalse(gateway_support._is_permanent_dns_error(error))


if __name__ == "__main__":
    unittest.main()
