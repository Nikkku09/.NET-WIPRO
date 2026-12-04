import os
import tempfile
import unittest

from app import create_app


class EventManagementTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.app = create_app(
            {
                "TESTING": True,
                "DATABASE": os.path.join(self.temp_dir.name, "test.sqlite3"),
                "JWT_SECRET": "test-secret-with-more-than-thirty-two-characters",
            }
        )
        self.client = self.app.test_client()
        self.participant_token = self.login("participant@events.local", "Participant123!")
        self.organizer_token = self.login("organizer@events.local", "Organizer123!")
        self.admin_token = self.login("admin@events.local", "Admin123!")

    def tearDown(self):
        self.temp_dir.cleanup()

    def login(self, email, password):
        response = self.client.post(
            "/api/auth/login", json={"email": email, "password": password}
        )
        self.assertEqual(response.status_code, 200)
        return response.get_json()["token"]

    def headers(self, token):
        return {"Authorization": "Bearer " + token}

    def create_event(self, capacity=1, status="published"):
        response = self.client.post(
            "/api/events",
            headers=self.headers(self.organizer_token),
            json={
                "title": "Community Meetup",
                "description": "A test event",
                "venue": "Main Hall",
                "event_date": "2030-07-12T10:00",
                "capacity": capacity,
                "status": status,
            },
        )
        self.assertEqual(response.status_code, 201)
        return response.get_json()["id"]

    def test_participant_cannot_create_events_and_registration_is_participant_only(self):
        response = self.client.post(
            "/api/events",
            headers=self.headers(self.participant_token),
            json={},
        )
        self.assertEqual(response.status_code, 403)

        response = self.client.post(
            "/api/auth/register",
            json={"name": "New Person", "email": "new@example.com", "password": "new-password"},
        )
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.get_json()["user"]["role"], "participant")

    def test_booking_capacity_duplicate_and_cancel_rebook(self):
        event_id = self.create_event(capacity=1)
        url = "/api/events/{}/bookings".format(event_id)
        first = self.client.post(url, headers=self.headers(self.participant_token))
        self.assertEqual(first.status_code, 201)

        duplicate = self.client.post(url, headers=self.headers(self.participant_token))
        self.assertEqual(duplicate.status_code, 409)
        booking_id = self.client.get(
            "/api/bookings", headers=self.headers(self.participant_token)
        ).get_json()["bookings"][0]["id"]

        cancel = self.client.delete(
            "/api/bookings/{}".format(booking_id),
            headers=self.headers(self.participant_token),
        )
        self.assertEqual(cancel.status_code, 200)
        rebook = self.client.post(url, headers=self.headers(self.participant_token))
        self.assertEqual(rebook.status_code, 201)

    def test_capacity_cannot_be_reduced_below_active_bookings(self):
        event_id = self.create_event(capacity=2)
        self.client.post(
            "/api/events/{}/bookings".format(event_id),
            headers=self.headers(self.participant_token),
        )
        second_account = self.client.post(
            "/api/auth/register",
            json={
                "name": "Second Attendee",
                "email": "second@example.com",
                "password": "second-password",
            },
        ).get_json()
        self.client.post(
            "/api/events/{}/bookings".format(event_id),
            headers=self.headers(second_account["token"]),
        )
        response = self.client.patch(
            "/api/events/{}".format(event_id),
            headers=self.headers(self.organizer_token),
            json={"capacity": 0},
        )
        self.assertEqual(response.status_code, 400)
        response = self.client.patch(
            "/api/events/{}".format(event_id),
            headers=self.headers(self.organizer_token),
            json={"capacity": 1},
        )
        self.assertEqual(response.status_code, 409)

    def test_event_fields_reject_malformed_json_types(self):
        response = self.client.post(
            "/api/events",
            headers=self.headers(self.organizer_token),
            json={
                "title": 12,
                "venue": "Main Hall",
                "event_date": "2030-07-12T10:00",
                "capacity": 5,
                "status": "published",
            },
        )
        self.assertEqual(response.status_code, 400)
        event_id = self.create_event(capacity=5)
        response = self.client.patch(
            "/api/events/{}".format(event_id),
            headers=self.headers(self.organizer_token),
            json={"status": []},
        )
        self.assertEqual(response.status_code, 400)

    def test_super_admin_can_publish_an_organizer_draft(self):
        event_id = self.create_event(status="draft")
        before = self.client.get(
            "/api/events", headers=self.headers(self.participant_token)
        ).get_json()["events"]
        self.assertNotIn(event_id, [event["id"] for event in before])

        response = self.client.patch(
            "/api/events/{}".format(event_id),
            headers=self.headers(self.admin_token),
            json={"status": "published"},
        )
        self.assertEqual(response.status_code, 200)
        after = self.client.get(
            "/api/events", headers=self.headers(self.participant_token)
        ).get_json()["events"]
        self.assertIn(event_id, [event["id"] for event in after])

    def test_invalid_or_missing_jwt_is_rejected(self):
        response = self.client.get("/api/events")
        self.assertEqual(response.status_code, 401)
        response = self.client.get(
            "/api/events", headers={"Authorization": "Bearer invalid"}
        )
        self.assertEqual(response.status_code, 401)


if __name__ == "__main__":
    unittest.main()
