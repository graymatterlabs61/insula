# Folders and adoption

## The Insula tree

Insula keeps everything under `~/Insula` (or `INSULA_HOME`). Model folders use the same category names as ComfyUI and stable-diffusion.cpp, so one tree can serve both tools:

| Folder | What goes there |
|---|---|
| `models/checkpoints` | All-in-one checkpoints (SD 1.5, SDXL) |
| `models/diffusion_models` | Diffusion transformers and UNets on their own (FLUX, Z-Image, Qwen-Image, Wan) |
| `models/text_encoders` | CLIP, T5, UMT5 and LLM text encoders |
| `models/vae` | VAEs |
| `models/loras` | LoRAs |
| `models/upscale_models` | ESRGAN-style upscalers |
| `models/llm/<model-id>` | GGUF chat models, plus `mmproj*.gguf` for vision |
| `models/safety` | Safety Pack ONNX models |
| `outputs/YYYY-MM-DD` | Every output, with a `.json` recipe next to it |

## Adopting other tools' folders

Insula never moves or copies files. It reads other folders where they are, and finds them on its own at every scan:

| App | Where Insula looks |
|---|---|
| ComfyUI | `basePath` in the Desktop app's `config.json` (`%APPDATA%\ComfyUI`, `~/Library/Application Support/ComfyUI`, `~/.config/ComfyUI`), the Desktop app's `extra_models_config.yaml`, Comfy Desktop installs in `%LOCALAPPDATA%\Comfy-Desktop\ComfyUI-Installs`, and `ComfyUI` or `ComfyUI_windows_portable\ComfyUI` in your home, Documents, Desktop, `AI` folder and the roots of drives C to H. Each install's `extra_model_paths.yaml` adds its folders with their category. |
| Pinokio | `pinokio/api/<app>/app/models` in your home and drive roots |
| A1111, Forge, reForge | `stable-diffusion-webui`, `stable-diffusion-webui-forge`, `stable-diffusion-webui-reForge`, `sd.webui/webui`, and one-click `webui_forge*/webui` folders |
| Fooocus, SwarmUI | `Fooocus/models` (and `Fooocus_win64*/Fooocus/models`), `SwarmUI/Models` |
| Stability Matrix | `LibraryPath` in its `library.json`, its app-data `Models` folder, `StabilityMatrix/Data/Models` |
| LM Studio | The folder in `~/.lmstudio-home-pointer`, then `~/.lmstudio` and `~/.cache/lm-studio`; its `downloadsFolder` setting if set |
| Ollama, Msty | `OLLAMA_MODELS`, `~/.ollama/models`, `/usr/share/ollama/.ollama/models` on Linux; Msty's app-data `models` |
| Jan, GPT4All, text-generation-webui | Their default model folders |
| llama.cpp, Hugging Face | `LLAMA_CACHE` or the llama.cpp cache folder; `HF_HUB_CACHE`, `HF_HOME/hub` or `~/.cache/huggingface/hub` (GGUF files only) |

A folder found two ways is scanned once. When an app's whole models folder is found, the category folders inside it that a ComfyUI yaml also lists are not scanned again.

Chat-model folders (LM Studio, Ollama, Jan, GPT4All, text-generation-webui, the caches) only count GGUF files and are not passed to sd-server. Ollama folders are read through their manifests: each `manifests/<registry>/<namespace>/<model>/<tag>` file names a GGUF blob in `blobs/`, and a vision projector blob when the model has one.

### From files to models

Files that match a catalog model by name and size make that catalog model installed. Every other file is read by its header:

- **GGUF:** its metadata says whether it is a chat model, a vision projector, an embedding model or a diffusion model. Chat models get their layer count, KV heads, head size and context length from the file, so the grade is computed like a catalog model's. A file named `mmproj*` in the same folder becomes the vision projector.
- **Safetensors and GGUF image models:** the tensor names tell SD 1.x, SDXL (and their inpainting versions), SD 2.x, the SDXL refiner, SD3, FLUX dev, schnell and Fill, all-in-one FLUX checkpoints, Chroma, Qwen-Image, Z-Image and Wan apart.
- SD 1.x and SDXL checkpoints run alone (the SDXL fp16 VAE is added when `sdxl_vae.safetensors` is present). For FLUX, Chroma, Z-Image, Qwen-Image and Wan, Insula takes the matching catalog model's file list and looks for each text encoder and VAE, first by exact name, then by the name without its precision or quant suffix (`t5xxl_fp8_e4m3fn_scaled` counts as `t5xxl`).

Found models show **License unknown**. Switch an app off in **Library > Found on this PC**, the whole search off in **Settings > Folders**, or set `INSULA_FIND_APPS=off`.

You can also add any folder in **Machine > Model folders**. Insula recognizes these folder names (case-insensitive): `Stable-diffusion`, `StableDiffusion`, `unet`, `clip`, `Lora`, `LyCORIS`, `VAE`, `ESRGAN`, `RealESRGAN`, `upscalers`. Any `.gguf` file outside those folders is treated as an LLM, which matches LM Studio's `publisher/repo/file.gguf` layout.

Adopted image-model folders are passed to sd-server as extra `--model-dir` roots. Adopted LLM files are referenced by absolute path in the llama-server preset file that Insula generates.

The scan skips hidden folders, follows symlinks without looping, stops at a depth of 8 folders and 50,000 files, and lists anything it skipped. A catalog model counts as installed when every one of its files is found with the right name and exact size.
