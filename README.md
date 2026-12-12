# see.tv

A public website for my own informative, friendly, enjoyable videos, built from scratch as a learning project and served from a home PC.

- Stack: Node.js + Express, Node's built-in SQLite, plain HTML pages
- Videos: one 720p H.264 MP4 each, converted with ffmpeg
- Public access: Tailscale Funnel; admin pages are private (this PC or Tailscale only)
- Languages: English and Arabic

See `plan.html` for the full build plan.

## Setup

1. Copy `.env.example` to `.env` and fill it in (never commit `.env`).
2. `npm install`

Video files and the database live in `C:\seetv-data\`, outside this repository.
