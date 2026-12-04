# Gather — Event Management System

A small full-stack event registration app built with Flask, SQLite and plain HTML/CSS/JavaScript.

## Run locally

```powershell
cd event-management-system
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:EVENTS_SECRET_KEY = "replace-this-with-a-long-random-secret"
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000).
The SQLite database is created in `instance\events.sqlite3` on first run.

## Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| Super Admin | `admin@events.local` | `Admin123!` |
| Event Organiser | `organizer@events.local` | `Organizer123!` |
| Participant | `participant@events.local` | `Participant123!` |

These are local demonstration accounts. Change or remove them before exposing the app to a network. Set a stable, private `EVENTS_SECRET_KEY` for any deployment; the app generates an ephemeral key if it is omitted.

## Features

- JWT sign-in, participant self-registration, and role-based API access.
- Super Admin and Organiser event creation, editing, publishing, cancellation and ownership checks.
- A dedicated Super Admin publication panel to review all organiser submissions and publish, unpublish, cancel or republish events.
- Participant registration, cancellation, booking history and rebooking.
- Atomic capacity checks and duplicate-booking protection using SQLite write transactions and a unique event/user constraint.
- Role-scoped dashboard metrics and CSV booking exports for Super Admins and Organisers.

Run the focused backend tests with:

```powershell
python -m unittest -v
```
