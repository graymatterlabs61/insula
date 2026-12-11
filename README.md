# Insula

**The local AI studio that knows what your machine can run.**
By [Gray Matter Labs](https://github.com/graymatterlabs61). Built to matter.

Insula runs open models for chat, images and video on your own GPU or CPU, in a browser tab served from your machine. No Python, no node graphs, no accounts, no telemetry. Your prompts, chats and outputs never leave your machine; Insula goes online only for the downloads listed under [What goes online](#what-goes-online). Before you download a model, it tells you how well it will run on your hardware, with numbers. After your first run, it replaces the estimate with what it measured.

> **Status: v0.4 public preview.**
> - **Tested:** the interface end to end, plus the catalog, grader, downloads and folders.
> - **Run on a real GPU:** image generation, with LoRAs, on NVIDIA under Windows.
> - **Still being checked:** chat, video and voice on real GPUs, and macOS and Linux.
>
> Grades are estimates until your first run. See [What works today](#what-works-today).

## Why Insula

ComfyUI can run almost anything, but you have to build the graph. LM Studio is a polished app for language models, including vision models that read images, but making images takes community plugins, and the app itself is closed source (its CLI and SDKs are MIT). Insula's bet is that the hard part isn't running models. It's knowing which one to run.

- **Grades before you download.** Every model shows Best, Good, Slow, CPU only or Not capable for *your* GPU, with the memory it needs, what you have, and the speed to expect. When a model comes in several quantized versions, it tells you which one to pick.
- **Uses the models you already have.** Insula reads your ComfyUI, LM Studio, Ollama, Stability Matrix and A1111/Forge model folders where they are. Nothing gets copied twice.
- **No Python.** It uses native engines ([llama.cpp](https://github.com/ggml-org/llama.cpp) and [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)) on CUDA, Metal, Vulkan or CPU.
- **Chat and images in one loop.** A local LLM can rewrite your prompt, any chat reply can become an image, and every output keeps its full recipe so you can remix it.
- **Updates that don't break your setup.** Engine builds and model files are pinned and checked by SHA-256.

## Quick start

1. **Check Node.js.** `node --version` must show 22.13 or newer (the current LTS is recommended). If it doesn't:

   | OS | Install Node.js |
   |---|---|
   | Windows | `winget install OpenJS.NodeJS.LTS`, then open a new terminal |
   | macOS | `brew install node`, or the installer from nodejs.org |
   | Linux | your package manager, or nodejs.org |

2. **Run Insula.** The same command on every OS:

   ```bash
   npx insula-studio
   ```

   If PowerShell says running scripts is disabled, use `npx.cmd insula-studio`.

3. **Open http://localhost:7471** in any browser. Insula prints that address when it starts, and only listens on this machine. Then open **Machine > Engines** and press **Install** (see [Engines](#engines)).

A GPU helps but isn't required: Insula grades every model for the machine it finds. Add `--port N` for another port, `--home DIR` to keep everything somewhere else. Models and outputs can also move later from **Settings > Folders**.

**From source** (to contribute):

```bash
git clone https://github.com/graymatterlabs61/insula
cd insula
npm install
npm start              # builds the UI and serves it at http://localhost:7471
```

### Engines

To run real models, Insula needs the two engine binaries. Pick one of these:

1. **Pinned builds:** open **Machine > Engines** and press **Install**. Insula downloads the upstream release pinned in `engines.lock.json`, checks its SHA-256 and unpacks it. Pinned builds cover Windows x64 (CUDA, Vulkan, CPU), Apple Silicon Macs (Metal) and Linux x64 (Vulkan, CPU). `npm run engines:lock` re-pins to newer releases.
2. **Your own builds:** in **Settings > Engines**, point Insula at an existing `llama-server` and `sd-server`. Use this where no pinned build fits, including Linux with an NVIDIA GPU.

### What goes online

Insula connects to the internet only for these:

| What | Where to | When |
|---|---|---|
| Model files, including the voice model and the Safety Pack | huggingface.co, which serves the files from its download hosts (*.hf.co) | When you download a model, turn on voice input or install the Safety Pack |
| Engine builds | GitHub releases pinned in `engines.lock.json` (github.com, served from release-assets.githubusercontent.com) | When you press Install in **Machine > Engines** |
| The online model list: a signed list of new models | GitHub (raw.githubusercontent.com) | At start and once a day. Turn it off in **Settings > Folders > Check for new models online**, or set `INSULA_CATALOG_FEED=off` |
| Library's Untested shelf: new chat models on Hugging Face, and the words you search Library for | huggingface.co | When you open Library's New view (at most every 6 hours), and when you search there with 3 or more letters. The same switch and `INSULA_CATALOG_FEED=off` turn it off |

The model list only adds entries to Library; nothing downloads until you choose a model, and a list that fails its signature check is ignored. A Hugging Face token, if you add one for gated models, is stored on this machine and sent only to huggingface.co. Like any download, these hosts see your IP address and which files you fetch.

Never sent: prompts, chats, images, videos, voice recordings, your files or your hardware details.

## Using it

- **Rail:** Chat, Image and Video, then Library, Gallery and Machine, with Settings at the bottom. Audio and 3D (v1.2) open from the command menu (Ctrl/⌘ K).
- **Chat:** the side panel has New chat, Bots (saved instructions, such as a translator or an editor) and your chat history, grouped by day and searchable. Replies render Markdown and show a reasoning model's thinking. Type `@` to attach a file, an image (for models that can see) or an earlier chat, and `/` for commands. Chats are saved on this machine.
- **Image and Video:** your creations fill the screen and the prompt bar floats at the bottom. Pick a mode (Create, Transform, Edit, Inpaint, Uncrop, Enhance), then open the model button to see every model with its grade on this machine, the aspect ratio, image count, steps and seed. Models that cannot do the chosen mode are listed with the reason. Open any result to remix, edit, inpaint, uncrop, enhance, animate or download it. Video makes clips from a prompt, or from an image with a model that supports it.
- **Inpaint:** add a picture, paint over what should change, describe what goes there.
- **Uncrop:** add a picture and extend any side, or pick Square, 4:3, 16:9, 9:16 or +25%.
- **LoRA:** the LoRA button lists every LoRA in your `loras` folders, grouped by the base model it was made for (read from the file header), with trigger words and weights from -2 to 2. LoRAs made for another model family are shown but cannot be added. The model panel also offers the chosen model's LoRAs behind a switch.
- **Bell:** Activity lists every generation while it runs and after, and Downloads shows model downloads with cancel and retry. Finished work also pops up top right.

## Measured grades

Grades start as estimates and become measured numbers in two ways: every job you run records its timing, and `npx insula-studio bench` measures every installed model in one go and writes a file you can share. Files in `catalog/measurements/` give everyone with the same GPU model measured grades. See `catalog/measurements/README.md`.

## Capability grades

| Grade | Meaning |
|---|---|
| **Best** | Runs entirely on your GPU with at least 15% memory to spare |
| **Good** | Fits, but needs a fallback (such as VAE tiling or a shorter LLM context) or leaves little memory spare |
| **Slow** | Part of the model has to run from system RAM |
| **CPU only** | No usable GPU, but your system RAM can hold it |
| **Not capable** | Needs more memory than this machine has |

LLM memory is calculated as the weights plus the exact KV cache for the context length, plus overhead. For image and video models it is the largest stage that has to sit in GPU memory at once (text encoder, diffusion model or VAE; all of them together on Apple unified memory), plus activation memory for the resolution (and frame count, for video). Speeds come from a per-GPU throughput table. Every grade is labeled **Estimated** until you run the model, and **Measured** after that. If a run fails with an out-of-memory error, the grade drops one step automatically. AMD and Intel GPUs run on the Vulkan backend, which is still experimental, so their grades stop at Good.

## Folders

```
~/Insula/                     (set INSULA_HOME to change it)
  models/
    checkpoints/  diffusion_models/  text_encoders/  vae/  loras/  controlnet/
    upscale_models/  clip_vision/  embeddings/  audio_encoders/  tokenizers/
    llm/<model-id>/*.gguf
    audio/  3d/  safety/  recipes/
  outputs/YYYY-MM-DD/         each output plus a .json recipe
  engines/                    pinned engine builds
  measurements/               files written by insula bench
  catalog-feed/               last verified copy of the online model list
  insula.db  logs/
```

**Settings > Folders** moves where new downloads and new outputs go, for example to a bigger drive. Nothing is moved: models in the old folder stay listed in Library and earlier outputs still open in Gallery.

The folder names match ComfyUI's, so either tool can use the same tree. See [docs/folders.md](docs/folders.md) for how adoption works.

### Models you already have

Insula looks for the model folders of other AI apps on your computer and uses what it finds where it is. Nothing is copied, moved or renamed.

| App | What Insula uses |
|---|---|
| ComfyUI (portable, manual install, Desktop), Pinokio | Checkpoints, diffusion models with their text encoders and VAE, LoRAs. Folders listed in `extra_model_paths.yaml` too. |
| A1111, Forge, reForge, Fooocus, SwarmUI, Stability Matrix | Checkpoints and LoRAs |
| LM Studio, Jan, GPT4All, text-generation-webui, llama.cpp cache, Hugging Face cache | GGUF chat models, with a vision projector when one sits next to the model |
| Ollama, Msty | Chat models from Ollama's manifests, named the way Ollama names them (`qwen3:8b`) |

Insula reads each file's header to tell what it is: a chat model's size and context length from its GGUF metadata, and an image or video model's family from its tensor names. SD 1.x and SDXL checkpoints run on their own. FLUX.1, Chroma, Z-Image, Qwen-Image, Krea 2, Ideogram 4, MOSS Image and Wan diffusion models run when Insula also finds the text encoders and VAE they need; Library says which file is missing when it does not. Files it cannot run yet (SD 2.x, SD3, FLUX Fill, all-in-one FLUX checkpoints, MiniMax H3) are listed with the reason.

Each app can be switched off in **Library > Installed > Found on this PC**, and the whole search in **Settings > Folders**. Set `INSULA_FIND_APPS=off` to keep Insula out of other apps' folders entirely. Models from other apps show **License unknown**: check where each one came from.

## Content policy

Insula does not refuse lawful content. Models are labeled **Filtered**, **Unfiltered** (safety tuning removed) or **Unknown**. Unfiltered chat models appear after an 18+ confirmation. Unfiltered image and video models also need the Safety Pack, because the protections below depend on it.

Two limits never switch off: Insula will not generate sexual content involving minors, and it will not make explicit edits of photos of real people. Every output is labeled as AI-generated in its metadata. Details are in [SAFETY.md](SAFETY.md) and [ACCEPTABLE_USE.md](ACCEPTABLE_USE.md).

## What works today

| Area | v0.4 |
|---|---|
| Hardware probe (NVIDIA, AMD, Intel, Apple Silicon; Windows, Linux, macOS) | Done, tested against captured outputs |
| Catalog of 38 models (35 ready, 3 on the roadmap), pinned to Hugging Face commits, with sizes and SHA-256 | Done |
| Online model list: signed, checked at start and daily, can be turned off | Done |
| Capability grader, variant recommendation, measured and community grades | Done |
| Folder adoption, duplicate detection, catalog matching | Done |
| Models and LoRAs from ComfyUI, LM Studio, Ollama and other apps, used in place | Done, tested against sample files; real installs still being checked |
| Image: create, transform, edit, inpaint, uncrop, enhance, LoRA, viewer | Done; create with LoRA run on a real NVIDIA GPU (Windows) |
| Video: from a prompt or an image (Wan 2.1 1.3B, Wan 2.2 5B and 14B) | Done, contract-tested against a fake engine; real-GPU runs still being checked. Off while adult mode is on |
| Chat with history, bots, Markdown, thinking and attachments; notification center; movable models and outputs folders | Done; chat on a real GPU still being checked |
| Job queue, outputs with recipes and AI labels, prompt safety checks | Done |
| Voice input (local speech to text, Qwen3-ASR on llama.cpp) | Done, optional in Settings; real-GPU run still being checked |
| Safety Pack (content, apparent-age and face models, run locally) and adult mode | Done; adult mode stays off unless the pack loads (fails closed) |
| llama.cpp and stable-diffusion.cpp adapters | Contract-tested against fake engines; image generation run on a real NVIDIA GPU (Windows); chat, video, voice, macOS and Linux still being checked |
| Pinned engine install | Done; llama.cpp b13045 and stable-diffusion.cpp master-1203 pinned with SHA-256, install tested on Windows CUDA |
| `npx insula-studio`, `insula bench` | Package built and tested from its packed files; not yet published to npm |
| Audio generation and 3D | Planned for v1.2, through an optional ComfyUI engine |

## Architecture

```
Browser (React)  ──REST + SSE──>  Insula server (Node, Fastify, SQLite)
                                    ├─ llama-server   (router mode, chat)
                                    ├─ sd-server      (native async API, image and video)
                                    └─ [v1.2] ComfyUI (attached, audio and 3D)
```

`packages/core` contains the shared types, the catalog schema, the GPU table, the grader, the folder rules and the prompt checks. It has no Node or DOM APIs, so the browser and the server grade models the same way.

## Development

Every script runs the same in PowerShell, cmd, bash and zsh.

```bash
npm run dev            # UI with hot reload at http://localhost:5173, API on 7471
npm start              # build the UI and run Insula at http://localhost:7471
npm test               # unit, contract and route tests (vitest)
npm run e2e            # Playwright UI tests (no engine; generation is checked on real GPUs)
npm run typecheck      # TypeScript, all three workspaces
npm run lint           # oxlint
npm run catalog:sync   # refresh pinned commits, sizes and hashes from Hugging Face
npm run package        # build the npm package in dist-pkg/
```

To add a model, open a PR with a YAML file in `catalog/` and run `npm run catalog:sync`. The schema is in `packages/core/src/schema.ts`.

## License

Code: [Apache-2.0](LICENSE). Each model has its own license, shown on its card. Insula never hosts model weights. The Insula and Gray Matter Labs names are covered in [TRADEMARKS.md](TRADEMARKS.md).

## Credits

Several interface components (the notification bell, toasts, delete button, theme selector, activity graph, model picker, streaming reply, AI status, web search and grid reveal) are adapted from [Rare UI](https://rareui.com) by Swami Malode. They live in `apps/web/src/components/rare/` and stay under Rare UI's own license (MIT with Commons Clause and an attribution requirement), in [apps/web/src/components/rare/LICENSE](apps/web/src/components/rare/LICENSE), not under Apache-2.0.
