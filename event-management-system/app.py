import csv
import io
import os
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from functools import wraps

import jwt
from flask import Flask, g, jsonify, request, send_from_directory
from werkzeug.security import check_password_hash, generate_password_hash


ROLES = {"super_admin", "organizer", "participant"}
EVENT_STATUSES = {"draft", "published", "cancelled"}


def create_app(test_config=None):
    app = Flask(__name__, static_folder="static", static_url_path="/static")
    app.config.update(
        DATABASE=os.path.join(app.instance_path, "events.sqlite3"),
        JWT_SECRET=os.environ.get("EVENTS_SECRET_KEY") or secrets.token_hex(32),
        JWT_TTL_HOURS=12,
    )
    if test_config:
        app.config.update(test_config)
    os.makedirs(os.path.dirname(app.config["DATABASE"]), exist_ok=True)

    def get_db():
        if "db" not in g:
            g.db = sqlite3.connect(app.config["DATABASE"], timeout=10)
            g.db.row_factory = sqlite3.Row
            g.db.execute("PRAGMA foreign_keys = ON")
        return g.db

    @app.teardown_appcontext
    def close_db(_error=None):
        db = g.pop("db", None)
        if db is not None:
            db.close()

    def initialize_db():
        with app.app_context():
            db = get_db()
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    password_hash TEXT NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('super_admin', 'organizer', 'participant')),
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS events (
                    id INTEGER PRIMARY KEY,
                    title TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    venue TEXT NOT NULL,
                    event_date TEXT NOT NULL,
                    capacity INTEGER NOT NULL CHECK (capacity > 0),
                    status TEXT NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'published', 'cancelled')),
                    organizer_id INTEGER NOT NULL REFERENCES users(id),
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS bookings (
                    id INTEGER PRIMARY KEY,
                    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
                    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
                    booked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE (event_id, user_id)
                );
                """
            )
            seed_demo_users(db)
            db.commit()

    def seed_demo_users(db):
        demo_users = [
            ("Super Admin", "admin@events.local", "Admin123!", "super_admin"),
            ("Event Organizer", "organizer@events.local", "Organizer123!", "organizer"),
            ("Sample Participant", "participant@events.local", "Participant123!", "participant"),
        ]
        for name, email, password, role in demo_users:
            db.execute(
                "INSERT OR IGNORE INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)",
                (name, email, generate_password_hash(password), role),
            )

        if db.execute("SELECT COUNT(*) FROM events").fetchone()[0] == 0:
            organizer_id = db.execute(
                "SELECT id FROM users WHERE email = ?", ("organizer@events.local",)
            ).fetchone()["id"]
            sample_date = (datetime.now(timezone.utc) + timedelta(days=14)).strftime(
                "%Y-%m-%dT%H:%M"
            )
            db.execute(
                """INSERT INTO events
                   (title, description, venue, event_date, capacity, status, organizer_id)
                   VALUES (?, ?, ?, ?, ?, 'published', ?)""",
                (
                    "Designing for Tomorrow",
                    "A one-day gathering for people shaping thoughtful digital experiences.",
                    "The Foundry, Bengaluru",
                    sample_date,
                    120,
                    organizer_id,
                ),
            )

    def json_error(message, status):
        return jsonify({"error": message}), status

    def get_user():
        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            return None
        token = header[7:]
        try:
            payload = jwt.decode(
                token,
                app.config["JWT_SECRET"],
                algorithms=["HS256"],
                options={"require": ["exp", "sub"]},
            )
            return get_db().execute(
                "SELECT id, name, email, role FROM users WHERE id = ?", (payload["sub"],)
            ).fetchone()
        except (jwt.InvalidTokenError, ValueError):
            return None

    def auth_required(*allowed_roles):
        def decorator(view):
            @wraps(view)
            def wrapped(*args, **kwargs):
                user = get_user()
                if user is None:
                    return json_error("A valid login is required.", 401)
                if allowed_roles and user["role"] not in allowed_roles:
                    return json_error("You do not have permission to do that.", 403)
                g.user = user
                return view(*args, **kwargs)

            return wrapped

        return decorator

    def issue_token(user):
        now = datetime.now(timezone.utc)
        return jwt.encode(
            {
                "sub": str(user["id"]),
                "iat": now,
                "exp": now + timedelta(hours=app.config["JWT_TTL_HOURS"]),
            },
            app.config["JWT_SECRET"],
            algorithm="HS256",
        )

    def event_row(row):
        item = dict(row)
        item["available_seats"] = max(0, item["capacity"] - item["active_bookings"])
        return item

    def can_manage_event(event):
        return g.user["role"] == "super_admin" or event["organizer_id"] == g.user["id"]

    def event_values(data, current=None, creating=False):
        data = data or {}
        values = {}
        for field in ("title", "description", "venue", "event_date", "capacity", "status"):
            if field in data:
                values[field] = data[field]
            elif current is not None:
                values[field] = current[field]
        if creating and not all(
            field in values for field in ("title", "venue", "event_date", "capacity")
        ):
            raise ValueError("Title, venue, date and capacity are required.")
        if not isinstance(values.get("title"), str):
            raise ValueError("Event title must be text.")
        if not isinstance(values.get("venue"), str):
            raise ValueError("Venue must be text.")
        if not isinstance(values.get("description", ""), str):
            raise ValueError("Description must be text.")
        title = values["title"].strip()
        venue = values["venue"].strip()
        description = values.get("description", "").strip()
        if not title or len(title) > 120:
            raise ValueError("Event title must be between 1 and 120 characters.")
        if not venue or len(venue) > 160:
            raise ValueError("Venue must be between 1 and 160 characters.")
        if len(description) > 3000:
            raise ValueError("Description must be 3000 characters or fewer.")
        try:
            datetime.strptime(values.get("event_date", ""), "%Y-%m-%dT%H:%M")
        except (TypeError, ValueError):
            raise ValueError("Event date must use YYYY-MM-DDTHH:MM format.")
        try:
            values["capacity"] = int(values["capacity"])
        except (TypeError, ValueError):
            raise ValueError("Capacity must be a positive whole number.")
        if values["capacity"] < 1:
            raise ValueError("Capacity must be a positive whole number.")
        status = values.get("status", "draft")
        if not isinstance(status, str) or status not in EVENT_STATUSES:
            raise ValueError("Choose draft, published or cancelled as the event status.")
        values["title"] = title
        values["venue"] = venue
        values["description"] = description
        values["status"] = status
        return values

    initialize_db()

    @app.get("/")
    def home():
        return send_from_directory(app.static_folder, "index.html")

    @app.post("/api/auth/login")
    def login():
        data = request.get_json(silent=True) or {}
        email = str(data.get("email", "")).strip().lower()
        password = data.get("password", "")
        user = get_db().execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if user is None or not check_password_hash(user["password_hash"], str(password)):
            return json_error("Email or password is incorrect.", 401)
        return jsonify(
            {
                "token": issue_token(user),
                "user": {key: user[key] for key in ("id", "name", "email", "role")},
            }
        )

    @app.post("/api/auth/register")
    def register():
        data = request.get_json(silent=True) or {}
        name = str(data.get("name", "")).strip()
        email = str(data.get("email", "")).strip().lower()
        password = str(data.get("password", ""))
        if not name or len(name) > 80:
            return json_error("Name must be between 1 and 80 characters.", 400)
        if "@" not in email or len(email) > 254:
            return json_error("Enter a valid email address.", 400)
        if len(password) < 8:
            return json_error("Password must be at least 8 characters.", 400)
        try:
            db = get_db()
            cursor = db.execute(
                "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, 'participant')",
                (name, email, generate_password_hash(password)),
            )
            db.commit()
        except sqlite3.IntegrityError:
            return json_error("An account with that email already exists.", 409)
        user = get_db().execute(
            "SELECT id, name, email, role FROM users WHERE id = ?", (cursor.lastrowid,)
        ).fetchone()
        return jsonify({"token": issue_token(user), "user": dict(user)}), 201

    @app.get("/api/auth/me")
    @auth_required()
    def me():
        return jsonify({"user": dict(g.user)})

    @app.get("/api/events")
    @auth_required()
    def list_events():
        db = get_db()
        query = """
            SELECT e.*, u.name AS organizer_name,
                   COUNT(b.id) AS active_bookings
            FROM events e
            JOIN users u ON u.id = e.organizer_id
            LEFT JOIN bookings b ON b.event_id = e.id AND b.status = 'active'
        """
        params = ()
        if g.user["role"] == "participant":
            query += " WHERE e.status = 'published'"
        elif g.user["role"] == "organizer":
            query += " WHERE e.organizer_id = ?"
            params = (g.user["id"],)
        query += " GROUP BY e.id ORDER BY e.event_date ASC"
        return jsonify({"events": [event_row(row) for row in db.execute(query, params)]})

    @app.post("/api/events")
    @auth_required("super_admin", "organizer")
    def create_event():
        try:
            values = event_values(request.get_json(silent=True), creating=True)
        except ValueError as error:
            return json_error(str(error), 400)
        db = get_db()
        cursor = db.execute(
            """INSERT INTO events
               (title, description, venue, event_date, capacity, status, organizer_id)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                values["title"],
                values["description"],
                values["venue"],
                values["event_date"],
                values["capacity"],
                values.get("status", "draft"),
                g.user["id"],
            ),
        )
        db.commit()
        return jsonify({"id": cursor.lastrowid}), 201

    @app.patch("/api/events/<int:event_id>")
    @auth_required("super_admin", "organizer")
    def update_event(event_id):
        db = get_db()
        current = db.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
        if current is None:
            return json_error("Event not found.", 404)
        if not can_manage_event(current):
            return json_error("You can only manage events assigned to you.", 403)
        try:
            values = event_values(request.get_json(silent=True), current=current)
        except ValueError as error:
            return json_error(str(error), 400)
        active = db.execute(
            "SELECT COUNT(*) FROM bookings WHERE event_id = ? AND status = 'active'",
            (event_id,),
        ).fetchone()[0]
        if values["capacity"] < active:
            return json_error("Capacity cannot be lower than the number of active bookings.", 409)
        db.execute(
            """UPDATE events SET title = ?, description = ?, venue = ?,
               event_date = ?, capacity = ?, status = ? WHERE id = ?""",
            (
                values["title"],
                values["description"],
                values["venue"],
                values["event_date"],
                values["capacity"],
                values["status"],
                event_id,
            ),
        )
        db.commit()
        return jsonify({"message": "Event updated."})

    @app.delete("/api/events/<int:event_id>")
    @auth_required("super_admin", "organizer")
    def delete_event(event_id):
        db = get_db()
        event = db.execute("SELECT * FROM events WHERE id = ?", (event_id,)).fetchone()
        if event is None:
            return json_error("Event not found.", 404)
        if not can_manage_event(event):
            return json_error("You can only manage events assigned to you.", 403)
        booking_count = db.execute(
            "SELECT COUNT(*) FROM bookings WHERE event_id = ?", (event_id,)
        ).fetchone()[0]
        if booking_count:
            return json_error("Events with booking history cannot be deleted.", 409)
        db.execute("DELETE FROM events WHERE id = ?", (event_id,))
        db.commit()
        return jsonify({"message": "Event deleted."})

    @app.post("/api/events/<int:event_id>/bookings")
    @auth_required("participant")
    def book_event(event_id):
        db = get_db()
        try:
            db.execute("BEGIN IMMEDIATE")
            event = db.execute(
                "SELECT id, status, capacity FROM events WHERE id = ?", (event_id,)
            ).fetchone()
            if event is None:
                db.rollback()
                return json_error("Event not found.", 404)
            if event["status"] != "published":
                db.rollback()
                return json_error("This event is not open for bookings.", 409)
            booking = db.execute(
                "SELECT id, status FROM bookings WHERE event_id = ? AND user_id = ?",
                (event_id, g.user["id"]),
            ).fetchone()
            if booking and booking["status"] == "active":
                db.rollback()
                return json_error("You already have an active booking for this event.", 409)
            active = db.execute(
                "SELECT COUNT(*) FROM bookings WHERE event_id = ? AND status = 'active'",
                (event_id,),
            ).fetchone()[0]
            if active >= event["capacity"]:
                db.rollback()
                return json_error("This event is fully booked.", 409)
            if booking:
                db.execute(
                    "UPDATE bookings SET status = 'active', booked_at = CURRENT_TIMESTAMP WHERE id = ?",
                    (booking["id"],),
                )
            else:
                db.execute(
                    "INSERT INTO bookings (event_id, user_id) VALUES (?, ?)",
                    (event_id, g.user["id"]),
                )
            db.commit()
            return jsonify({"message": "Your place is confirmed."}), 201
        except sqlite3.Error:
            db.rollback()
            raise

    @app.delete("/api/bookings/<int:booking_id>")
    @auth_required("participant")
    def cancel_booking(booking_id):
        db = get_db()
        result = db.execute(
            """UPDATE bookings SET status = 'cancelled'
               WHERE id = ? AND user_id = ? AND status = 'active'""",
            (booking_id, g.user["id"]),
        )
        if result.rowcount == 0:
            return json_error("Active booking not found.", 404)
        db.commit()
        return jsonify({"message": "Booking cancelled."})

    @app.get("/api/bookings")
    @auth_required("participant")
    def booking_history():
        rows = get_db().execute(
            """SELECT b.id, b.status, b.booked_at, e.id AS event_id, e.title,
                      e.venue, e.event_date, e.status AS event_status
               FROM bookings b JOIN events e ON e.id = b.event_id
               WHERE b.user_id = ? ORDER BY b.booked_at DESC""",
            (g.user["id"],),
        )
        return jsonify({"bookings": [dict(row) for row in rows]})

    @app.get("/api/dashboard")
    @auth_required()
    def dashboard():
        db = get_db()
        role = g.user["role"]
        organizer_filter = ""
        params = ()
        if role == "organizer":
            organizer_filter = " WHERE organizer_id = ?"
            params = (g.user["id"],)
        total_events = db.execute(
            "SELECT COUNT(*) FROM events" + organizer_filter, params
        ).fetchone()[0]
        published_events = db.execute(
            "SELECT COUNT(*) FROM events"
            + organizer_filter
            + (" AND" if organizer_filter else " WHERE")
            + " status = 'published'",
            params,
        ).fetchone()[0]
        if role == "participant":
            active_bookings = db.execute(
                "SELECT COUNT(*) FROM bookings WHERE user_id = ? AND status = 'active'",
                (g.user["id"],),
            ).fetchone()[0]
        else:
            active_bookings = db.execute(
                """SELECT COUNT(*) FROM bookings b JOIN events e ON e.id = b.event_id
                   WHERE b.status = 'active'"""
                + (" AND e.organizer_id = ?" if role == "organizer" else ""),
                params,
            ).fetchone()[0]
        participants = (
            db.execute("SELECT COUNT(*) FROM users WHERE role = 'participant'").fetchone()[0]
            if role == "super_admin"
            else None
        )
        return jsonify(
            {
                "events_total": total_events,
                "published_events": published_events,
                "active_bookings": active_bookings,
                "participants": participants,
            }
        )

    @app.get("/api/reports/bookings.csv")
    @auth_required("super_admin", "organizer")
    def booking_report():
        db = get_db()
        query = """
            SELECT e.title, e.event_date, e.venue, u.name AS participant,
                   u.email, b.status, b.booked_at
            FROM bookings b
            JOIN events e ON e.id = b.event_id
            JOIN users u ON u.id = b.user_id
        """
        params = ()
        if g.user["role"] == "organizer":
            query += " WHERE e.organizer_id = ?"
            params = (g.user["id"],)
        query += " ORDER BY e.event_date, u.name"
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(
            ["Event", "Event date", "Venue", "Participant", "Email", "Booking status", "Booked at"]
        )
        for row in db.execute(query, params):
            writer.writerow(tuple(row))
        return app.response_class(
            output.getvalue(),
            mimetype="text/csv",
            headers={"Content-Disposition": "attachment; filename=event-bookings.csv"},
        )

    @app.post("/api/users")
    @auth_required("super_admin")
    def create_user():
        data = request.get_json(silent=True) or {}
        name = str(data.get("name", "")).strip()
        email = str(data.get("email", "")).strip().lower()
        password = str(data.get("password", ""))
        role = data.get("role")
        if not name or len(name) > 80:
            return json_error("Name must be between 1 and 80 characters.", 400)
        if "@" not in email or len(email) > 254:
            return json_error("Enter a valid email address.", 400)
        if len(password) < 8:
            return json_error("Password must be at least 8 characters.", 400)
        if not isinstance(role, str) or role not in {"organizer", "participant"}:
            return json_error("Role must be organizer or participant.", 400)
        try:
            db = get_db()
            cursor = db.execute(
                "INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)",
                (name, email, generate_password_hash(password), role),
            )
            db.commit()
        except sqlite3.IntegrityError:
            return json_error("An account with that email already exists.", 409)
        return jsonify({"id": cursor.lastrowid, "message": "Account created."}), 201

    return app


app = create_app()


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5000")), debug=True)
