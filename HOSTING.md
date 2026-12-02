# Hosting

This project uses a Node.js/Express API and SQLite, so InfinityFree can serve
the frontend but cannot run the complete application by itself. The deployment
is split between an InfinityFree static site and a Render Node web service.

## 1. Deploy the API to Render

1. Push this project to a Git repository and connect that repository in Render.
2. Create a Blueprint from the repository root. Render reads `render.yaml`.
   The service uses a paid Starter instance and a 1 GB persistent disk for the
   SQLite database.
3. The Blueprint allows `https://swiftroutelogistics.site.je`. If you also use
   another origin, such as a `www` hostname, add it comma-separated to
   `FRONTEND_ORIGINS` in the Render service environment.
4. Optionally set `GEMINI_API_KEY` as a Render secret to enable LOGI. Do not
   commit or publish API secrets.
5. Wait for `/api/health` to report `{"ok":true,...}`. Copy the service's
   `onrender.com` origin for the frontend build.

The Firebase Admin SDK gets its project ID from the Blueprint and verifies
Firebase ID tokens; this app does not need a downloaded service-account key.
Add the deployed website domain to Firebase Authentication's authorized
domains so browser sign-in can work.

## 2. Build the static frontend

Create or rotate a Google Maps browser key in Google Cloud. Restrict it to the
Maps APIs used by the app and to the final website's HTTP referrers. This key is
embedded in the public frontend and must not be treated as a server secret.

In PowerShell, from the project root, set the API origin and the restricted
Maps key, then build:

```powershell
$env:VITE_API_BASE_URL = 'https://YOUR-RENDER-SERVICE.onrender.com'
$env:VITE_GOOGLE_MAPS_API_KEY = 'YOUR_RESTRICTED_MAPS_KEY'
bun run build
```

The build produces `dist`. Upload the *contents* of `dist` (including
`.htaccess`) to the InfinityFree website's document root. The `.htaccess`
rewrite supports client-side routes; API calls go to the Render origin.

## 3. Verify

- Open the InfinityFree website and check `/api/health` on the Render origin.
- Test public tracking, Firebase sign-in, dispatch writes, and LOGI if enabled.
- Confirm the Maps key's allowed website referrers include the exact HTTPS
  production domain(s).
- Keep Render at one instance while using SQLite. The persistent disk is
  attached to a single instance and is not a multi-instance database.

The deploy cannot be completed until the project is pushed to a Git repository
and connected in Render, the Render API origin is known, and the frontend is
rebuilt with that origin and a restricted Maps key.
