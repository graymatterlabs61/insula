# Security

Insula serves a local web app on `127.0.0.1`. It rejects requests whose Host header is not localhost (to block DNS rebinding), requires a session cookie for every API call, and rejects cross-origin requests. Model downloads accept only `.safetensors`, `.gguf` and `.onnx` files and are verified by SHA-256 where the catalog lists a hash. Engine builds are pinned and verified by SHA-256.

To report a vulnerability, or a way around a hard limit in [SAFETY.md](SAFETY.md), use GitHub's private vulnerability reporting on this repository. Please don't open a public issue. We aim to reply within 7 days.
