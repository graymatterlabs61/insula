# Community measurements

Grades start as estimates. Files in this folder turn them into measured numbers for everyone with the same GPU model and backend.

## Add yours

1. Install the models you want to measure.
2. Run `npx insula-studio bench`. Add `--models z-image-turbo,qwen3-8b` to measure only some.
3. Open a pull request that adds the file it wrote (in `~/Insula/measurements/`) to this folder.

## Format (version 1)

```json
{
  "version": 1,
  "app": "insula 0.2.0",
  "gpu": { "name": "NVIDIA GeForce RTX 4060 Laptop GPU", "memTotalMB": 8188, "backend": "cuda" },
  "os": "win32",
  "measurements": [
    { "modelId": "z-image-turbo", "variantId": "q8_0", "settingsKey": "1024x1024", "peakMB": null, "seconds": 6.4, "tokensPerSecond": null, "oom": false, "at": "2026-12-07T10:00:00.000Z" }
  ]
}
```

Matching uses the GPU model (from Insula's GPU table) and the backend, never the machine. A machine's own runs always beat community numbers. Files that do not match the schema are skipped with a warning on the Machine screen. You can also drop files into `~/Insula/measurements/community/` to use them locally.
