# Product-owned LanguageTool image

This directory defines the Warpgogol Language Tools backend image. It builds LanguageTool 6.8 from the pinned upstream commit `e807fcde6a6506191e1470744d2345da28c26be6` and never depends on the community `erikvl87/languagetool` image at runtime.

The image intentionally omits outbound Internet access requirements, public API exposure, fasttext language detection, n-gram downloads, and mutable `latest` references. Consumers reach it only through the Worker/Durable Object facade.

Build locally:

```sh
pnpm image:build
```

The build script emits BuildKit metadata when available and runs a vulnerability scanner only when `trivy`, `grype`, or Docker Scout is already installed. Scanner absence is recorded as an explicit verification gap rather than silently treated as a pass.
