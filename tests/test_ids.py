from datetime import datetime, timedelta, timezone
import unittest
from unittest.mock import patch

from backend.core.ids import new_ulid, ulid_created_at


ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def _canonical_ulid(timestamp_ms, random_bits=0):
    value = (timestamp_ms << 80) | random_bits
    characters = []
    for _ in range(26):
        characters.append(ALPHABET[value & 31])
        value >>= 5
    return "".join(reversed(characters))


class UlidCreatedAtTests(unittest.TestCase):
    def test_epoch_and_each_millisecond_are_exact_aware_utc(self):
        for timestamp_ms in (0, 1, 999, 1000, 1001):
            with self.subTest(timestamp_ms=timestamp_ms):
                result = ulid_created_at(_canonical_ulid(timestamp_ms))
                self.assertEqual(result, datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=timestamp_ms))
                self.assertIs(result.tzinfo, timezone.utc)

    def test_known_timestamp_roundtrips_through_the_existing_generator(self):
        expected = datetime(2026, 11, 20, 7, 17, 3, 123000, tzinfo=timezone.utc)
        with patch("backend.core.ids.time.time", return_value=expected.timestamp()), patch("backend.core.ids.secrets.randbits", return_value=123456789):
            identifier = new_ulid()
        self.assertEqual(ulid_created_at(identifier), expected)
        self.assertEqual(ulid_created_at(identifier).isoformat(), "2026-11-20T07:17:03.123000+00:00")

    def test_eight_hour_display_conversion_happens_once_without_altering_the_instant(self):
        timestamp_ms = 1795159023123
        result = ulid_created_at(_canonical_ulid(timestamp_ms))
        local = result.astimezone(timezone(timedelta(hours=8)))
        self.assertEqual(result.isoformat(), "2026-11-20T07:17:03.123000+00:00")
        self.assertEqual(local.isoformat(), "2026-11-20T15:17:03.123000+08:00")
        self.assertEqual(result.timestamp(), local.timestamp())

    def test_random_suffix_never_changes_allocation_time(self):
        timestamp_ms = 1795159023123
        expected = ulid_created_at(_canonical_ulid(timestamp_ms))
        for random_bits in (0, 1, 32, 123456789, (1 << 79), (1 << 80) - 1):
            with self.subTest(random_bits=random_bits):
                self.assertEqual(ulid_created_at(_canonical_ulid(timestamp_ms, random_bits)), expected)

    def test_parser_does_not_consult_wall_clock_randomness_or_local_timezone(self):
        with patch("backend.core.ids.time.time", side_effect=AssertionError("clock read")), patch("backend.core.ids.secrets.randbits", side_effect=AssertionError("randomness read")):
            result = ulid_created_at("00000000000000000000000000")
        self.assertEqual(result, datetime(1970, 1, 1, tzinfo=timezone.utc))

    def test_noncanonical_identifiers_are_not_normalized_or_guessed(self):
        valid = _canonical_ulid(1795159023123, (1 << 80) - 1)
        invalid_values = (None, False, 0, 123, b"0" * 26, [], {}, "", valid[:-1], valid + "0",
            " " + valid, valid + " ", valid.lower(), "8" + valid[1:], "Z" + valid[1:],
            "0" * 25 + "I", "0" * 25 + "L", "0" * 25 + "O", "0" * 25 + "U",
            "0" * 25 + "!", "0" * 25 + "\n", "0" * 25 + "０", "0" * 25 + "é")
        for value in invalid_values:
            with self.subTest(value=repr(value)):
                self.assertIsNone(ulid_created_at(value))

    def test_last_representable_millisecond_is_valid_but_datetime_overflow_is_not(self):
        epoch = datetime(1970, 1, 1, tzinfo=timezone.utc)
        maximum = datetime(9999, 12, 31, 23, 59, 59, 999000, tzinfo=timezone.utc)
        delta = maximum - epoch
        maximum_ms = delta.days * 86400000 + delta.seconds * 1000 + delta.microseconds // 1000
        self.assertEqual(ulid_created_at(_canonical_ulid(maximum_ms)), maximum)
        self.assertIsNone(ulid_created_at(_canonical_ulid(maximum_ms + 1)))
        self.assertIsNone(ulid_created_at("7" + "Z" * 25))


if __name__ == "__main__":
    unittest.main()
