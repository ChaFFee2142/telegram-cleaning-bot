# Development workflow

- Always start implementation work on `dev` (or a feature branch based on `dev`), never directly on `main`.
- Test and deploy changes to the isolated `telegram-cleaning-bot-dev` Worker using `npm run deploy:dev` first.
- Keep production bot credentials, storage, and deployment separate from dev.
- Promote changes to `main` only when the user explicitly requests it. Pushing `main` triggers production deployment.
