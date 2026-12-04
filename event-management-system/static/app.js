const root = document.querySelector("#root");
const toast = document.querySelector("#toast");
const eventDialog = document.querySelector("#event-dialog");
const eventForm = document.querySelector("#event-form");

const state = {
  token: localStorage.getItem("gather-token"),
  user: null,
  activeTab: "overview",
  events: [],
  bookings: [],
  dashboard: null,
  authMode: "login",
  adminFilter: "all",
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function prettyRole(role) {
  return ({ super_admin: "Super Admin", organizer: "Event Organiser", participant: "Participant" })[role] || role;
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function notify(message, type = "success") {
  toast.textContent = message;
  toast.className = `toast toast-visible ${type === "error" ? "toast-error" : ""}`;
  window.clearTimeout(notify.timeout);
  notify.timeout = window.setTimeout(() => toast.classList.remove("toast-visible"), 3200);
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) headers.set("Authorization", `Bearer ${state.token}`);
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401 && state.token) {
    signOut(false);
    throw new Error("Your session has expired. Please sign in again.");
  }
  const contentType = response.headers.get("content-type") || "";
  const result = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) throw new Error(result.error || "Something went wrong. Please try again.");
  return result;
}

function signOut(showMessage = true) {
  localStorage.removeItem("gather-token");
  state.token = null;
  state.user = null;
  state.events = [];
  state.bookings = [];
  state.dashboard = null;
  renderAuth();
  if (showMessage) notify("You have been signed out.");
}

function renderAuth() {
  const isRegister = state.authMode === "register";
  root.innerHTML = `
    <div class="auth-layout">
      <section class="auth-story">
        <a class="brand brand-light" href="/" aria-label="Gather home"><span class="brand-mark">g.</span> gather</a>
        <div class="story-copy">
          <p class="eyebrow eyebrow-light">MAKE SPACE FOR WHAT'S NEXT</p>
          <h1>Good things<br>happen <em>together.</em></h1>
          <p>One calm place to bring people together, manage every detail, and make every seat count.</p>
        </div>
        <div class="story-footer"><span class="story-dot"></span> Your next great gathering starts here.</div>
        <div class="story-orbit orbit-one"></div><div class="story-orbit orbit-two"></div>
      </section>
      <section class="auth-panel">
        <div class="auth-card">
          <span class="mobile-brand brand"><span class="brand-mark">g.</span> gather</span>
          <p class="eyebrow">${isRegister ? "JOIN THE COMMUNITY" : "WELCOME BACK"}</p>
          <h2>${isRegister ? "Create your account" : "Sign in to Gather"}</h2>
          <p class="auth-subtitle">${isRegister ? "Get your place at events worth showing up for." : "Your events and community, all in one place."}</p>
          <form id="auth-form" class="stack-form">
            ${isRegister ? `<label>Your name<input name="name" autocomplete="name" required maxlength="80" placeholder="Alex Morgan"></label>` : ""}
            <label>Email address<input name="email" type="email" autocomplete="email" required placeholder="you@company.com"></label>
            <label>Password<input name="password" type="password" autocomplete="${isRegister ? "new-password" : "current-password"}" minlength="${isRegister ? "8" : "1"}" required placeholder="${isRegister ? "At least 8 characters" : "Enter your password"}"></label>
            <button type="submit" class="button button-primary button-wide">${isRegister ? "Create account" : "Sign in"} <span aria-hidden="true">→</span></button>
            <p class="form-error" id="auth-error" role="alert"></p>
          </form>
          <p class="auth-switch">${isRegister ? "Already have an account?" : "New to Gather?"}
            <button type="button" class="text-button" data-auth-mode="${isRegister ? "login" : "register"}">${isRegister ? "Sign in" : "Create an account"}</button>
          </p>
          <div class="auth-note"><span class="lock-icon">⌑</span> Secure access with role-based permissions</div>
        </div>
      </section>
    </div>`;
  root.querySelector("#auth-form").addEventListener("submit", authenticate);
  root.querySelector("[data-auth-mode]").addEventListener("click", (event) => {
    state.authMode = event.currentTarget.dataset.authMode;
    renderAuth();
  });
}

async function authenticate(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const error = root.querySelector("#auth-error");
  const submit = event.currentTarget.querySelector('[type="submit"]');
  submit.disabled = true;
  submit.textContent = "Please wait…";
  error.textContent = "";
  try {
    const endpoint = state.authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    const result = await api(endpoint, {
      method: "POST",
      body: JSON.stringify(Object.fromEntries(form.entries())),
    });
    state.token = result.token;
    state.user = result.user;
    localStorage.setItem("gather-token", result.token);
    state.activeTab = result.user.role === "super_admin" ? "admin" : "overview";
    await loadWorkspace();
  } catch (requestError) {
    error.textContent = requestError.message;
    submit.disabled = false;
    submit.textContent = state.authMode === "register" ? "Create account →" : "Sign in →";
  }
}

async function loadWorkspace() {
  try {
    const [dashboard, events] = await Promise.all([
      api("/api/dashboard"),
      api("/api/events"),
    ]);
    state.dashboard = dashboard;
    state.events = events.events;
    if (state.user.role === "participant") {
      const history = await api("/api/bookings");
      state.bookings = history.bookings;
    }
    renderWorkspace();
  } catch (error) {
    if (state.token) notify(error.message, "error");
  }
}

function navItem(tab, label, icon) {
  return `<button class="nav-link ${state.activeTab === tab ? "nav-active" : ""}" data-tab="${tab}">
    <span class="nav-icon">${icon}</span><span>${label}</span>
    ${tab === "bookings" && state.bookings.filter((booking) => booking.status === "active").length
      ? `<span class="nav-count">${state.bookings.filter((booking) => booking.status === "active").length}</span>` : ""}
  </button>`;
}

function renderWorkspace() {
  const participant = state.user.role === "participant";
  const manager = !participant;
  const admin = state.user.role === "super_admin";
  const greetingName = escapeHtml(state.user.name.split(" ")[0]);
  const tabs = `<nav class="side-nav">
      <p class="nav-label">WORKSPACE</p>
      ${navItem("overview", "Overview", "⌂")}
      ${navItem("events", participant ? "Explore events" : admin ? "All events" : "Your events", "◷")}
      ${admin ? navItem("admin", "Admin panel", "▦") : ""}
      ${participant ? navItem("bookings", "My bookings", "▤") : navItem("reports", "Reports", "▥")}
      ${admin ? navItem("accounts", "Team access", "♧") : ""}
      <p class="nav-label nav-label-lower">YOUR ACCOUNT</p>
      <div class="account-mini"><span class="avatar">${escapeHtml(greetingName.slice(0, 1).toUpperCase())}</span><span><b>${greetingName}</b><small>${escapeHtml(prettyRole(state.user.role))}</small></span></div>
      <button class="nav-link signout-link" data-signout><span class="nav-icon">↪</span><span>Sign out</span></button>
    </nav>`;
  root.innerHTML = `
    <div class="app-layout">
      <aside class="sidebar">
        <a class="brand" href="#" data-home><span class="brand-mark">g.</span> gather</a>
        ${tabs}
        <div class="sidebar-note"><span class="note-spark">✳</span><b>Make it memorable.</b><p>Every great event starts with a little intention.</p></div>
      </aside>
      <section class="main-area">
        <header class="topbar">
          <div class="breadcrumbs"><span>Workspace</span><span class="crumb-slash">/</span><b>${escapeHtml(tabTitle())}</b></div>
          <div class="topbar-right"><span class="today-label">${new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date())}</span>
            <span class="avatar avatar-small">${escapeHtml(greetingName.slice(0, 1).toUpperCase())}</span></div>
        </header>
        <main class="page-content">${renderActivePage(greetingName, manager)}</main>
      </section>
    </div>`;
  root.querySelectorAll("[data-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeTab = button.dataset.tab;
      renderWorkspace();
    });
  });
  root.querySelector("[data-signout]").addEventListener("click", () => signOut());
  root.querySelector("[data-home]").addEventListener("click", (event) => {
    event.preventDefault();
    state.activeTab = "overview";
    renderWorkspace();
  });
  root.querySelectorAll("[data-book-event]").forEach((button) => button.addEventListener("click", bookEvent));
  root.querySelectorAll("[data-cancel-booking]").forEach((button) => button.addEventListener("click", cancelBooking));
  root.querySelectorAll("[data-edit-event]").forEach((button) => button.addEventListener("click", () => openEventDialog(Number(button.dataset.editEvent))));
  root.querySelectorAll("[data-delete-event]").forEach((button) => button.addEventListener("click", deleteEvent));
  root.querySelectorAll("[data-set-status]").forEach((button) => button.addEventListener("click", setEventStatus));
  root.querySelectorAll("[data-admin-filter]").forEach((button) => button.addEventListener("click", () => {
    state.adminFilter = button.dataset.adminFilter;
    renderWorkspace();
  }));
  root.querySelectorAll("[data-new-event]").forEach((button) => button.addEventListener("click", () => openEventDialog()));
  root.querySelectorAll("[data-download-report]").forEach((button) => button.addEventListener("click", downloadReport));
  root.querySelectorAll("[data-create-user]").forEach((form) => form.addEventListener("submit", createUser));
}

function tabTitle() {
  return ({ overview: "Overview", events: state.user.role === "participant" ? "Explore events" : state.user.role === "super_admin" ? "All events" : "Your events", admin: "Admin panel", bookings: "My bookings", reports: "Reports", accounts: "Team access" })[state.activeTab];
}

function renderActivePage(greetingName, manager) {
  if (state.activeTab === "events") return renderEventsPage(manager);
  if (state.activeTab === "admin" && state.user.role === "super_admin") return renderAdminPage();
  if (state.activeTab === "bookings") return renderBookingsPage();
  if (state.activeTab === "reports") return renderReportsPage();
  if (state.activeTab === "accounts") return renderAccountsPage();
  return renderOverview(greetingName, manager);
}

function renderOverview(greetingName, manager) {
  const dashboard = state.dashboard || {};
  const cards = manager
    ? [
      ["Total events", dashboard.events_total ?? 0, "◇", "Across your workspace"],
      ["Published", dashboard.published_events ?? 0, "↗", "Open for registrations"],
      ["Active bookings", dashboard.active_bookings ?? 0, "◉", "Confirmed seats"],
      ...(state.user.role === "super_admin" ? [["Participants", dashboard.participants ?? 0, "♧", "Registered accounts"]] : []),
    ]
    : [
      ["Discover", state.events.length, "◇", "Events open to you"],
      ["My bookings", dashboard.active_bookings ?? 0, "◉", "Your confirmed places"],
      ["Places to explore", state.events.filter((item) => item.available_seats > 0).length, "↗", "Still welcoming guests"],
    ];
  const nextEvents = [...state.events]
    .filter((item) => item.status === "published")
    .sort((a, b) => new Date(a.event_date) - new Date(b.event_date))
    .slice(0, 3);
  return `
    <div class="welcome-row">
      <div><p class="eyebrow">YOUR GATHERING PLACE</p><h1>Good ${greetingName} <span class="wave">✳</span></h1><p class="page-intro">${manager ? "A clear view of your events and the people coming together." : "Find your next moment to connect, learn and be inspired."}</p></div>
      ${manager ? `<button class="button button-primary" data-new-event><span>＋</span> Create event</button>` : `<button class="button button-primary" data-tab="events">Explore events <span>→</span></button>`}
    </div>
    <section class="stat-grid">${cards.map(([label, value, icon, caption]) => `<article class="stat-card"><div class="stat-top"><span>${label}</span><span class="stat-icon">${icon}</span></div><strong>${value}</strong><small>${caption}</small></article>`).join("")}</section>
    ${state.user.role === "super_admin" ? `<section class="insight-banner"><div class="insight-icon">✳</div><div><b>Everything in one place</b><p>Manage events, organisers and attendance from your Gather workspace.</p></div><button class="text-button" data-tab="accounts">Manage team access <span>→</span></button></section>` : ""}
    ${state.user.role === "super_admin" ? `<section class="admin-shortcut"><div><b>Review event publishing</b><p>${state.events.filter((item) => item.status === "draft").length} event${state.events.filter((item) => item.status === "draft").length === 1 ? "" : "s"} waiting for a publishing decision.</p></div><button class="button button-outline button-small" data-tab="admin">Open Admin Panel <span>→</span></button></section>` : ""}
    <section class="section-block">
      <div class="section-heading"><div><p class="eyebrow">${manager ? "UP NEXT" : "CURATED FOR YOU"}</p><h2>${manager ? "Upcoming events" : "A reason to get together"}</h2></div><button class="text-button" data-tab="events">View all <span>→</span></button></div>
      ${nextEvents.length ? `<div class="event-grid">${nextEvents.map((item) => eventCard(item, manager)).join("")}</div>` : `<div class="empty-state"><span class="empty-illustration">✳</span><h3>No upcoming events yet</h3><p>${manager ? "Create an event to bring your community together." : "Check back soon for something worth showing up for."}</p></div>`}
    </section>`;
}

function renderEventsPage(manager) {
  const pageHeading = manager ? "All the details, in one place." : "Find your people.";
  return `<div class="welcome-row">
    <div><p class="eyebrow">${manager ? "EVENT MANAGEMENT" : "WHAT'S HAPPENING"}</p><h1>${pageHeading}</h1><p class="page-intro">${manager ? "Create, publish and keep each event running smoothly." : "A little inspiration for your calendar."}</p></div>
    ${manager ? `<button class="button button-primary" data-new-event><span>＋</span> Create event</button>` : ""}
    </div>
    <div class="filter-row"><span class="result-count">${state.events.length} ${state.events.length === 1 ? "event" : "events"}</span><span class="filter-note">Sorted by date <span>↕</span></span></div>
    ${state.events.length ? `<div class="event-grid event-grid-all">${state.events.map((item) => eventCard(item, manager)).join("")}</div>` : `<div class="empty-state"><span class="empty-illustration">✳</span><h3>No events to show</h3><p>${manager ? "Create your first event to get things started." : "There are no published events just yet."}</p></div>`}`;
}

function renderAdminPage() {
  const counts = {
    all: state.events.length,
    draft: state.events.filter((item) => item.status === "draft").length,
    published: state.events.filter((item) => item.status === "published").length,
    cancelled: state.events.filter((item) => item.status === "cancelled").length,
  };
  const filteredEvents = state.adminFilter === "all"
    ? state.events
    : state.events.filter((item) => item.status === state.adminFilter);
  const filters = [
    ["all", "All events"],
    ["draft", "Needs publishing"],
    ["published", "Published"],
    ["cancelled", "Cancelled"],
  ];
  return `<div class="welcome-row">
      <div><p class="eyebrow">SUPER ADMINISTRATION</p><h1>Event control centre.</h1><p class="page-intro">Review every organiser's event, control what is published, and keep the calendar up to date.</p></div>
      <button class="button button-primary" data-new-event><span>＋</span> Create event</button>
    </div>
    <section class="admin-summary">
      <div class="admin-summary-mark">▦</div>
      <div class="admin-summary-copy"><span>PUBLICATION WORKFLOW</span><h2>${counts.draft ? `${counts.draft} event${counts.draft === 1 ? "" : "s"} need${counts.draft === 1 ? "s" : ""} your review` : "You're all caught up"}</h2><p>Only published events appear in the participant event catalogue.</p></div>
      <div class="admin-summary-numbers"><div><b>${counts.published}</b><span>Published</span></div><i></i><div><b>${counts.draft}</b><span>Needs review</span></div></div>
    </section>
    <div class="admin-toolbar"><div><p class="eyebrow">ALL ORGANISER EVENTS</p><h2>Manage publications</h2></div><span class="admin-total">${state.events.length} total</span></div>
    <div class="admin-filters" role="tablist" aria-label="Filter events by publication status">
      ${filters.map(([filter, label]) => `<button role="tab" aria-selected="${state.adminFilter === filter}" class="admin-filter ${state.adminFilter === filter ? "admin-filter-active" : ""}" data-admin-filter="${filter}">${label}<span>${counts[filter]}</span></button>`).join("")}
    </div>
    ${filteredEvents.length ? `<div class="admin-event-list">${filteredEvents.map(adminEventRow).join("")}</div>` : `<div class="empty-state admin-empty"><span class="empty-illustration">✳</span><h3>${state.adminFilter === "draft" ? "No events waiting for review" : `No ${escapeHtml(state.adminFilter)} events`}</h3><p>${state.adminFilter === "draft" ? "New organiser submissions will appear here." : "Choose another status filter to see more events."}</p></div>`}`;
}

function adminEventRow(item) {
  const statusActions = item.status === "draft"
    ? `<button class="button button-primary button-small" data-set-status="${item.id}" data-status="published">Publish event</button>`
    : item.status === "published"
      ? `<button class="button button-outline button-small" data-set-status="${item.id}" data-status="draft">Unpublish</button><button class="button button-quiet button-small" data-set-status="${item.id}" data-status="cancelled">Cancel event</button>`
      : `<button class="button button-outline button-small" data-set-status="${item.id}" data-status="published">Republish</button>`;
  return `<article class="admin-event-row">
    <div class="admin-event-main">
      <div class="admin-event-mark ${item.status === "published" ? "mark-live" : ""}">${item.status === "published" ? "↗" : "◇"}</div>
      <div class="admin-event-copy"><div class="admin-event-title"><h3>${escapeHtml(item.title)}</h3><span class="admin-status status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span></div>
        <p>${escapeHtml(formatDate(item.event_date))} <span>·</span> ${escapeHtml(item.venue)}</p>
        <small>Organised by ${escapeHtml(item.organizer_name || "Gather admin")} <span>·</span> ${item.active_bookings} / ${item.capacity} seats booked</small>
      </div>
    </div>
    <div class="admin-event-actions">${statusActions}<button class="button button-outline button-small" data-edit-event="${item.id}">Edit details</button></div>
  </article>`;
}

function eventCard(item, manager) {
  const percent = Math.min(100, Math.round((item.active_bookings / item.capacity) * 100));
  const date = new Date(item.event_date);
  const dateParts = Number.isNaN(date.getTime()) ? ["—", ""] : [
    new Intl.DateTimeFormat(undefined, { month: "short" }).format(date).toUpperCase(),
    new Intl.DateTimeFormat(undefined, { day: "2-digit" }).format(date),
  ];
  const action = manager
    ? `<div class="card-actions"><button class="button button-outline button-small" data-edit-event="${item.id}">Edit event</button><button class="icon-button delete-button" data-delete-event="${item.id}" aria-label="Delete ${escapeHtml(item.title)}">⌫</button></div>`
    : `<button class="button ${item.available_seats > 0 ? "button-primary" : "button-disabled"} button-small" data-book-event="${item.id}" ${item.available_seats < 1 ? "disabled" : ""}>${item.available_seats > 0 ? "Book a place" : "Fully booked"} <span>→</span></button>`;
  return `<article class="event-card">
    <div class="event-art ${["art-sage", "art-peach", "art-lilac", "art-sky"][item.id % 4]}">
      <span class="date-tile"><b>${dateParts[0]}</b><strong>${dateParts[1]}</strong></span>
      <span class="art-symbol">${["✳", "◒", "✦", "◈"][item.id % 4]}</span>
      <span class="status-pill status-${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>
    </div>
    <div class="event-card-body">
      <div class="event-meta"><span>${escapeHtml(formatDate(item.event_date))}</span><span class="meta-dot">·</span><span>${escapeHtml(item.venue)}</span></div>
      <h3>${escapeHtml(item.title)}</h3>
      <p class="event-description">${escapeHtml(item.description || "A chance to learn, connect and share ideas.")}</p>
      ${manager ? `<div class="capacity-line"><span>${item.active_bookings} of ${item.capacity} seats filled</span><b>${percent}%</b></div><div class="capacity-track"><span style="width:${percent}%"></span></div>` : `<div class="attendee-note"><span class="attendee-avatars"><i>✳</i><i>◌</i><i>⌁</i></span><span>${item.available_seats} ${item.available_seats === 1 ? "place" : "places"} remaining</span></div>`}
      ${manager && item.organizer_name ? `<p class="organizer-caption">Hosted by ${escapeHtml(item.organizer_name)}</p>` : ""}
      ${action}
    </div>
  </article>`;
}

function renderBookingsPage() {
  if (!state.bookings.length) {
    return `<div class="welcome-row"><div><p class="eyebrow">YOUR ATTENDANCE</p><h1>My bookings</h1><p class="page-intro">All your event plans, neatly together.</p></div></div><div class="empty-state"><span class="empty-illustration">◌</span><h3>Your calendar is open</h3><p>Once you book an event, you’ll find it here.</p><button class="button button-primary" data-tab="events">Explore events <span>→</span></button></div>`;
  }
  return `<div class="welcome-row"><div><p class="eyebrow">YOUR ATTENDANCE</p><h1>My bookings</h1><p class="page-intro">All your event plans, neatly together.</p></div></div>
    <div class="booking-list">${state.bookings.map((booking) => `<article class="booking-row">
      <div class="booking-date"><b>${escapeHtml(new Intl.DateTimeFormat(undefined, { month: "short" }).format(new Date(booking.event_date)).toUpperCase())}</b><strong>${escapeHtml(new Intl.DateTimeFormat(undefined, { day: "2-digit" }).format(new Date(booking.event_date)))}</strong></div>
      <div class="booking-info"><h3>${escapeHtml(booking.title)}</h3><p>${escapeHtml(formatDate(booking.event_date))} <span>·</span> ${escapeHtml(booking.venue)}</p></div>
      <span class="booking-status status-${escapeHtml(booking.status)}">${escapeHtml(booking.status)}</span>
      ${booking.status === "active" ? `<button class="button button-quiet button-small" data-cancel-booking="${booking.id}">Cancel booking</button>` : `<span class="cancelled-note">Booking cancelled</span>`}
    </article>`).join("")}</div>`;
}

function renderReportsPage() {
  const dashboard = state.dashboard || {};
  return `<div class="welcome-row"><div><p class="eyebrow">YOUR EVENT INTELLIGENCE</p><h1>Reports that make sense.</h1><p class="page-intro">A simple snapshot of the community showing up.</p></div><button class="button button-primary" data-download-report><span>↓</span> Download CSV</button></div>
    <section class="stat-grid">
      <article class="stat-card"><div class="stat-top"><span>Events created</span><span class="stat-icon">◇</span></div><strong>${dashboard.events_total ?? 0}</strong><small>In your workspace</small></article>
      <article class="stat-card"><div class="stat-top"><span>Live events</span><span class="stat-icon">↗</span></div><strong>${dashboard.published_events ?? 0}</strong><small>Open for registrations</small></article>
      <article class="stat-card"><div class="stat-top"><span>Confirmed seats</span><span class="stat-icon">◉</span></div><strong>${dashboard.active_bookings ?? 0}</strong><small>Across your events</small></article>
      ${state.user.role === "super_admin" ? `<article class="stat-card"><div class="stat-top"><span>Participants</span><span class="stat-icon">♧</span></div><strong>${dashboard.participants ?? 0}</strong><small>Registered accounts</small></article>` : ""}
    </section>
    <section class="report-panel"><div class="report-icon">▤</div><div><h3>Booking detail report</h3><p>Download attendee names, event details and booking status as a spreadsheet-friendly CSV.</p></div><button class="button button-outline button-small" data-download-report>Export report <span>→</span></button></section>`;
}

function renderAccountsPage() {
  return `<div class="welcome-row"><div><p class="eyebrow">WORKSPACE ADMINISTRATION</p><h1>Bring your team in.</h1><p class="page-intro">Create organiser access or participant accounts for your community.</p></div></div>
    <section class="account-panel">
      <div class="account-panel-heading"><span class="account-panel-icon">♧</span><div><h2>Create an account</h2><p>New accounts use a role with carefully scoped access.</p></div></div>
      <form class="stack-form account-form" data-create-user>
        <label>Full name<input name="name" required maxlength="80" placeholder="Jordan Lee"></label>
        <label>Email address<input name="email" type="email" required placeholder="jordan@company.com"></label>
        <label>Temporary password<input name="password" type="password" required minlength="8" placeholder="At least 8 characters"></label>
        <label>Role<select name="role"><option value="organizer">Event Organiser</option><option value="participant">Participant</option></select></label>
        <button class="button button-primary" type="submit">Create account <span>→</span></button>
      </form>
    </section>`;
}

async function bookEvent(event) {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api(`/api/events/${button.dataset.bookEvent}/bookings`, { method: "POST" });
    notify(result.message);
    await loadWorkspace();
  } catch (error) {
    notify(error.message, "error");
    button.disabled = false;
  }
}

async function cancelBooking(event) {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api(`/api/bookings/${button.dataset.cancelBooking}`, { method: "DELETE" });
    notify(result.message);
    await loadWorkspace();
  } catch (error) {
    notify(error.message, "error");
    button.disabled = false;
  }
}

function openEventDialog(eventId) {
  const event = state.events.find((item) => item.id === eventId);
  eventForm.reset();
  eventForm.elements.event_id.value = event ? event.id : "";
  document.querySelector("#event-dialog-title").textContent = event ? "Edit event" : "Create an event";
  eventForm.elements.title.value = event?.title || "";
  eventForm.elements.description.value = event?.description || "";
  eventForm.elements.venue.value = event?.venue || "";
  eventForm.elements.event_date.value = event?.event_date || "";
  eventForm.elements.capacity.value = event?.capacity || 50;
  eventForm.elements.status.value = event?.status || "draft";
  eventDialog.showModal();
}

eventForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const values = Object.fromEntries(new FormData(eventForm).entries());
  const eventId = values.event_id;
  delete values.event_id;
  values.capacity = Number(values.capacity);
  try {
    await api(eventId ? `/api/events/${eventId}` : "/api/events", {
      method: eventId ? "PATCH" : "POST",
      body: JSON.stringify(values),
    });
    eventDialog.close();
    notify(eventId ? "Event updated." : "Event created.");
    await loadWorkspace();
  } catch (error) {
    notify(error.message, "error");
  }
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => eventDialog.close());
});

eventDialog.addEventListener("click", (event) => {
  if (event.target === eventDialog) eventDialog.close();
});

async function deleteEvent(event) {
  const eventId = event.currentTarget.dataset.deleteEvent;
  const item = state.events.find((candidate) => candidate.id === Number(eventId));
  if (!item || !window.confirm(`Delete “${item.title}”? Events with booking history cannot be deleted.`)) return;
  try {
    await api(`/api/events/${eventId}`, { method: "DELETE" });
    notify("Event deleted.");
    await loadWorkspace();
  } catch (error) {
    notify(error.message, "error");
  }
}

async function setEventStatus(event) {
  const button = event.currentTarget;
  const eventId = Number(button.dataset.setStatus);
  const status = button.dataset.status;
  const item = state.events.find((candidate) => candidate.id === eventId);
  if (!item) return;
  const action = status === "published" ? "publish" : status === "draft" ? "unpublish" : "cancel";
  if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} “${item.title}”?`)) return;
  button.disabled = true;
  try {
    await api(`/api/events/${eventId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    notify(`Event ${status === "draft" ? "unpublished" : status}.`);
    await loadWorkspace();
  } catch (error) {
    notify(error.message, "error");
    button.disabled = false;
  }
}

async function downloadReport() {
  try {
    const response = await fetch("/api/reports/bookings.csv", {
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || "Unable to download the report.");
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = "event-bookings.csv";
    link.click();
    URL.revokeObjectURL(url);
    notify("Your report is ready.");
  } catch (error) {
    notify(error.message, "error");
  }
}

async function createUser(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const values = Object.fromEntries(new FormData(form).entries());
  try {
    const result = await api("/api/users", { method: "POST", body: JSON.stringify(values) });
    form.reset();
    notify(result.message);
  } catch (error) {
    notify(error.message, "error");
  }
}

async function boot() {
  if (!state.token) {
    renderAuth();
    return;
  }
  try {
    const result = await api("/api/auth/me");
    state.user = result.user;
    if (state.user.role === "super_admin" && state.activeTab === "overview") {
      state.activeTab = "admin";
    }
    await loadWorkspace();
  } catch (_error) {
    if (!state.token) renderAuth();
  }
}

boot();
