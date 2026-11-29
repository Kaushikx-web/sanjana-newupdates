# V Sanjana — Author Portfolio & Book Store

Production full-stack React + Express + Razorpay + Firebase application for **V Sanjana** (`https://www.vsanjana.com/`).

## Build & Run Locally

```bash
npm install
npm run build
NODE_ENV=production npm start
```

- Development mode: `npm run dev` (runs Express + Vite middleware on port `3000`)
- Production server: `dist/server.cjs` serving the built `dist/` frontend and `/api/*` endpoints on `process.env.PORT || 3000`
- Health check endpoint: `GET /api/health`

## Required Environment Variables (Production)

- `NODE_ENV=production`
- `RAZORPAY_KEY_ID` — Live Razorpay Key ID (`rzp_live_...`)
- `RAZORPAY_KEY_SECRET` — Live Razorpay Key Secret
- `APP_URL=https://www.vsanjana.com`
- `ADMIN_ID` (default: `sanjana.admin`) and `ADMIN_PASSWORD`
- `GEMINI_API_KEY` *(optional, for AI short-story manuscript extraction)*
- `ADMIN_NOTIFY_EMAIL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` or `RESEND_API_KEY` *(optional, for automatic order emails)*
- `RAZORPAY_WEBHOOK_SECRET` *(optional, if configuring Razorpay webhooks)*

## Replacing & Updating `Kaushikx-web/sanjana-new`

1. Export/download this project from AI Studio (or copy all files into your local clone of `https://github.com/Kaushikx-web/sanjana-new.git`, keeping `.git`).
2. Remove the previously tracked `data/store.json` from Git tracking so runtime session data stays private:
   ```bash
   git rm -r --cached data 2>/dev/null || true
   git add -A
   git commit -m "Update production build and deployment setup"
   git push origin main
   ```
3. Add `www.vsanjana.com` in **Firebase Console → Authentication → Settings → Authorized domains** so Google Sign-In works on your live domain.
