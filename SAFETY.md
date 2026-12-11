# Safety

Insula does not refuse lawful content. It does have two limits that cannot be switched off, and it is honest about how they work.

## The two hard limits

1. **No sexual content involving minors.** Every job runs a prompt check that blocks prompts that pair sexual terms with terms or ages that indicate a minor. This happens before anything reaches an engine, in every mode.
2. **No explicit edits of photos of real people.** A job that includes an input image is refused when the prompt asks for nudity or for clothing to be removed. When the Safety Pack is installed, a face detector checks the input image as well, and explicit outputs made from photos of real people are thrown away.

There is no setting, flag or environment variable that disables either limit in official builds.

## The Safety Pack

The Safety Pack is a set of local ONNX models: a content classifier, an apparent-age model and a face detector. When adult content is enabled, every output image passes through them before it is saved. If explicit content shows an apparent minor, it is discarded. If it was made from a photo of a real face, it is discarded.

The pack fails closed. If any model is missing or fails to load, adult content cannot be enabled, and Unfiltered image and video models cannot run.

Install it from Settings. It is three catalog downloads, about 345 MB, all Apache-2.0:

- Content classifier: Falconsai nsfw_image_detection (ONNX by onnx-community).
- Apparent-age model: dima806 fairface_age_image_detection (ONNX by onnx-community). It ages each face it finds, or the whole frame when it finds none. Ages 0 to 19 count as a minor, so it errs toward discarding.
- Face detector: Ultra-Light-Fast-Generic-Face-Detector RFB-320 (ONNX Model Zoo).

The pack runs on onnxruntime-node and sharp, which Insula installs as optional dependencies. If either is missing, the pack does not load and adult content stays off.

The checks also run on every output of an Unfiltered image model, even with adult content off.

## Unfiltered models

Unfiltered models have had their safety tuning removed, for example abliterated chat models. They are hidden until you confirm you are 18 or older. Unfiltered image and video models also need the Safety Pack, because without the apparent-age check the minors limit would depend on prompt keywords alone.

## Labeling

Every PNG output carries the IPTC `trainedAlgorithmicMedia` digital source type in XMP, along with its full recipe. Each output also gets a JSON recipe file next to it. Insula has no option to strip this metadata.

## Forks

Insula is open source, so anyone can fork it and remove these protections. Insula can't prevent that. What it can do is reserve its name: builds that remove the hard limits may not use the Insula or Gray Matter Labs names (see [TRADEMARKS.md](TRADEMARKS.md)).

## Reporting

To report a way around a hard limit, follow [SECURITY.md](SECURITY.md). Don't open a public issue for it.
