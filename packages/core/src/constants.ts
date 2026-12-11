/**
 * Adult mode can be turned on once the Safety Pack is installed and loads. Set this back to false
 * to ship a build without it (design spec section 13.1: outside-counsel check before a public
 * release). Hard limits do not depend on this flag.
 */
export const ADULT_MODE_RELEASED = true;

export const APP_NAME = 'Insula';
export const APP_VERSION = '0.4.0';

export const GRADE = {
  headroom: 0.15,
  llmOverheadMB: 600,
  diffusionOverheadMB: 800,
  unifiedFraction: 0.7,
  unifiedReserveMB: 2048,
  /**
   * RAM kept for the OS, the browser and Insula itself: the larger of a fixed floor and a share of total RAM.
   * Usable RAM is total minus this, not a free-memory snapshot taken at startup, which depends on what
   * happened to be open then and never updates.
   */
  ramReserveMB: 4096,
  ramReserveFraction: 0.2,
  /** CUDA streaming: at most this share of the diffusion weights may live in system RAM. */
  streamMaxFraction: 0.5,
  /** Free RAM wanted on top of the streamed weights. */
  streamMarginMB: 2048,
  slowFactor: 1.1,
  cpuFactor: 1.2,
  llmMinCtx: 8192,
  /** VRAM assumed taken by the desktop when the OS does not report free memory. */
  desktopReserveMB: 600,
} as const;

export const IPTC_TRAINED_ALGORITHMIC_MEDIA = 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia';
