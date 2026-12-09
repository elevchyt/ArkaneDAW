# ArkaneDAW website

The landing page, built with Next.js and deployed on Vercel (project root directory: `site`).

```bash
npm install
npm run dev     # http://localhost:3000
npm run build
```

- The download buttons always point at the latest GitHub release. `lib/release.ts` reads it from the GitHub API
  (cached, refreshed every 10 minutes). If the API fails it falls back to the `releases/latest` redirect and the
  asset naming rule in `docs/RELEASING.md`. Set `GITHUB_TOKEN` in Vercel to avoid the API's per-IP rate limit.
- The visitor's OS is read from the request (`lib/os.ts`) and its download comes first. Add `?os=windows`,
  `?os=linux` or `?os=mac` to the URL to test.
- Colours mirror the app's theme in `src/renderer/src/styles.css`. The icons in `app/` are made from
  `resources/icons`.
