# Changelog

## Unreleased

**Changed**
- The npm package is `insula-studio`: run `npx insula-studio`, and `npx insula-studio bench` to measure. The command it installs is still `insula`. It replaces an earlier scoped name that was never published.
- The source lives at https://github.com/graymatterlabs61/insula.
- README: a quick start, and a table of everything Insula fetches from the internet and when.
- Settings → Privacy names the daily online model list alongside downloads.

## 0.4.0 (Public preview)

**New**
- Models you already have: Insula finds the model folders of ComfyUI (portable, manual, Desktop and its `extra_model_paths.yaml`), Pinokio, A1111, Forge, Fooocus, SwarmUI, Stability Matrix, LM Studio, Ollama, Msty, Jan, GPT4All, text-generation-webui, the llama.cpp cache and the Hugging Face cache, and uses their models where they are.
- GGUF chat models become chat models, graded from their own metadata, with a vision projector when there is one. Ollama models keep Ollama's names.
- SD 1.x and SDXL checkpoints become image models. FLUX, Chroma, Z-Image, Qwen-Image and Wan diffusion models do too when their text encoders and VAE are found, under ComfyUI's usual file names or close ones.
- LoRAs from those folders appear in the LoRA browser, grouped by app as well as by base model.
- Library > Found on this PC: each app with its folders, model and LoRA counts, and a switch. Files Insula cannot run yet are listed with the reason.
- Settings > Folders: one switch for the whole search. `INSULA_FIND_APPS=off` keeps Insula out of other apps' folders.
- A one-time notice says what was found.
- Voice input, off by default. Settings > Voice input turns on a mic button in Chat, Image and Video, and downloads Qwen3-ASR (1.7B, or 0.6B on small machines) if none is installed. Speech is transcribed by llama.cpp on this machine; audio never leaves it.
- Machine > Engines > Install downloads the pinned llama.cpp or stable-diffusion.cpp build, checks its SHA-256 and unpacks it, with the CUDA runtime on Windows.
- Engines pinned: llama.cpp b13045, stable-diffusion.cpp master-1203-da1c031.
- Border Beam on the prompt box while a job runs, a Thinking Orb while chat composes, and a Distortion Wave reveal for new images (libraries.dev, MIT).

**Changed**
- The image engine gets only folders that can hold image models, and restarts with the new list before its next job when a folder is added, removed or switched off. Before, a folder added while it ran stayed invisible until a restart.
- App overhaul: the Fit bar shows how the whole catalog grades on this machine, on the Create screens and Machine. Empty screens lead with what runs here and how fast.
- A bottom tab bar on phones. Audio and 3D leave the rail and open from the command menu (Ctrl/⌘ K).
- New shell logo in the theme orange, also used as the favicon.

**Removed**
- Demo mode and the mock engine. Insula always runs on llama.cpp and stable-diffusion.cpp; `--mock`, `?demo`, `npm run dev:native` and `npm run build:demo` are gone. If the server isn't running, the UI says so and offers Retry.

**Fixed**
- `npm run engines:lock` pinned a llama.cpp release that had no binaries. It now takes the newest release with binaries that is at least 6 hours old, and no longer mistakes the cudart runtime zips for engine builds.
- Engine install on Windows uses the system `tar.exe`. Git for Windows' GNU tar on PATH failed on `C:\` paths.
- The Machine screen no longer shows a Vulkan note because of an integrated GPU, and names Metal correctly on Macs.

## 0.3.0 (Public preview)

**New**
- Icon rail: Chat, Image, Video, Audio, 3D, then Library, Gallery and Machine, with Settings in its own block.
- Chat panel with New chat, Bots (saved instructions that persist with each chat) and searchable history grouped by day.
- Image and Video: a full-width creations grid with a floating prompt bar, a model and settings dialog that lists every model with its grade and why it cannot run a mode, an inline download button, a LoRA browser grouped by base model, and a viewer with remix, edit, inpaint, uncrop, enhance, animate and download.
- Notification bell: Activity (every generation, live and finished) and Downloads (with cancel and retry). Toasts top right.
- Settings > Folders: move where new downloads and outputs go, with a folder browser.
- RTX 50-series desktop and laptop GPUs in the grade table.

**Changed**
- Outputs are served by id, so they still open after their folder changes.

## 0.2.1

- Windows: every npm script now runs in PowerShell and cmd. `npm run dev` starts the API and the hot-reloading UI together; `npm start -- --mock` runs the built app with the mock engine.
- The UI gets its session under the Vite dev server (before, it quietly fell back to demo mode).
- The server's own address explains how to build the UI, or redirects to the dev UI, instead of a bare 404.
- Security updates: @fastify/static 11 and zod 4 (both had high-severity advisories); vitest 5 and Playwright 1.65 for the test tools. `npm audit` reports 0 vulnerabilities.

## 0.2.0 (Developer Preview 2)

**New**
- LoRA picker in Studio and Video. Insula reads each LoRA's safetensors header to tell its base model and trigger words, refuses LoRAs made for another model family, and counts LoRA size in the memory grade.
- Inpaint with a brush, eraser, invert and clear. Uncrop with presets and per-side extents up to 1024 px, on the native engine's `mask_image`.
- Measured grades: `insula bench`, community measurement files in `catalog/measurements/`, and an export button on the Machine screen. A machine's own runs beat community numbers.
- An `npx` launcher with `--port`, `--home`, `--mock`, `--version` and `--help`.
- Studio picks the best-graded model when none is chosen.

**Fixed**
- Video is refused while adult mode is on, because frames cannot be checked yet.
- Engine crash messages include the last log lines; an engine that dies out of memory is recorded as an out-of-memory result.
- Model files with the same name in two folders resolve by folder, or fail with a clear message.
- Downloads: a whole `.part` file is checked and kept, HTTP 416 restarts the file once, destinations cannot leave `models/`, and every catalog file is pinned to a commit.
- Engine files without a checksum are not installed.
- Adopted folders are stored by their real path, without duplicates; adopting a category folder such as `loras` directly now works.
- Prompt enhance stops when the browser disconnects.
- `--port 0` works (the host check follows the port the server actually bound).

## 0.1.0 (Developer Preview)

First release: hardware probe, capability grades, 25-model catalog, folder adoption, Studio, Chat, Video preview, Library, Gallery, Machine, Settings, demo mode, and the content limits.
