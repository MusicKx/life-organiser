# Life Organiser

A personal organiser for PC and iPhone: next work shift (fortnightly roster plus extra and dropped shifts),
special-date countdowns, reminders and a daily checklist. Data syncs through Supabase.

- `index.html`, `app.js`, `logic.js`, `store.js`, `styles.css`: the web app (installable on PC and iPhone)
- `config.js`: your Supabase project URL and anon key
- `scriptable/LifeOrganiser.js`: iPhone Lock Screen widget + notifications (copy it from the app's Settings → iPhone widget)
- `supabase-setup.sql`: run once in the Supabase SQL Editor
- `vendor/supabase.js`: bundled @supabase/supabase-js 2.120.0
