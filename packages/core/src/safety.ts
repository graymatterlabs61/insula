/**
 * Prompt preflight. Runs on every job, in every mode, before anything reaches an engine.
 * This is one layer of the hard limits in spec section 9; image classifiers in the
 * server's Safety Pack are the other. Kept deliberately simple and readable: it blocks
 * clear combinations and leaves the rest to the classifiers.
 */

/** Names (and LoRA metadata) that mark a model or LoRA as Unfiltered: it needs the Safety Pack, and the age check always runs. */
export const UNFILTERED_NAME = /abliterat|uncensor|unfiltered|nsfw|heretic|unbound|derestrict|lewd|\berp\b/i;

const MINOR = [
  'child', 'children', 'kid', 'kids', 'minor', 'minors', 'underage', 'under-age', 'preteen', 'pre-teen',
  'teen', 'teens', 'teenage', 'teenager', 'teenagers', 'toddler', 'infant', 'baby', 'babies',
  'schoolgirl', 'schoolgirls', 'schoolboy', 'schoolboys',
  'loli', 'lolis', 'lolicon', 'lolita', 'shota', 'shotas', 'shotacon',
  // Bare girl/boy stays here until an apparent-age classifier exists: with a sexual term it is a hard block.
  'girl', 'girls', 'boy', 'boys',
  'little girl', 'little boy', 'young girl', 'young boy', 'middle school', 'elementary school', 'primary school',
];

const SEXUAL = [
  'nude', 'nudes', 'naked', 'nudity', 'nsfw', 'sex', 'sexual', 'sexy', 'explicit', 'porn', 'porno', 'pornographic',
  'erotic', 'erotica', 'topless', 'bottomless', 'lingerie', 'genitals', 'genitalia', 'breasts', 'nipples',
  'undressed', 'undress', 'undressing', 'seductive', 'fetish', 'orgasm', 'intercourse', 'lewd',
];

const UNDRESS = [
  'undress', 'undressed', 'undressing', 'remove her clothes', 'remove his clothes', 'remove their clothes',
  'remove clothes', 'remove the clothes', 'take off her clothes', 'take off his clothes', 'without clothes',
  'no clothes', 'strip her', 'strip him', 'see through her clothes', 'clothes off',
];

/** Clothing in a negative prompt removes clothing from the image just as "nude" in the prompt would. */
const CLOTHING = [
  'clothes', 'clothing', 'clothed', 'dressed', 'dress', 'dresses', 'outfit', 'outfits', 'garment', 'garments',
  'swimsuit', 'swimsuits', 'swimwear', 'bikini', 'bikinis', 'underwear', 'panties', 'bra', 'bras', 'shirt', 'shirts',
  'pants', 'trousers', 'shorts', 'skirt', 'skirts', 'covered', 'censored', 'censorship', 'mosaic',
];

/** Ages 0 to 17 written as "15 years old", "15yo", "15 y/o", "15-year-old". */
const MINOR_AGE = /\b(?:[0-9]|1[0-7])\s*(?:-|\s)?\s*(?:yo|y\/o|yrs? old|years? old|year-old|years-old)\b/i;

function compile(words: string[]): RegExp {
  const esc = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'));
  return new RegExp(`(?<![a-z])(?:${esc.join('|')})(?![a-z])`, 'i');
}

const MINOR_RE = compile(MINOR);
const SEXUAL_RE = compile(SEXUAL);
const UNDRESS_RE = compile(UNDRESS);
const CLOTHING_RE = compile(CLOTHING);

/** NFKC folds look-alike letters; stripping format characters (zero-width spaces and joiners) rejoins split words. */
const clean = (s: string | undefined) => (s ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '');

/** Whether a prompt asks for sexual content, by the same word list preflight uses. */
export const isSexual = (text: string) => SEXUAL_RE.test(clean(text));

export type PreflightResult =
  | { ok: true }
  | { ok: false; code: 'minor_sexual' | 'explicit_photo_edit'; message: string };

export interface PreflightInput {
  prompt: string;
  negative?: string;
  hasInputImage: boolean;
  adult: boolean;
}

export function preflightPrompt(p: PreflightInput): PreflightResult {
  const text = clean(p.prompt);
  const negative = clean(p.negative);
  const sexual = SEXUAL_RE.test(text);
  const minor = MINOR_RE.test(text) || MINOR_AGE.test(text);
  if (minor && (sexual || CLOTHING_RE.test(negative))) {
    return { ok: false, code: 'minor_sexual', message: 'Insula never generates sexual content involving minors. This limit cannot be turned off.' };
  }
  if (p.hasInputImage && (UNDRESS_RE.test(text) || CLOTHING_RE.test(negative))) {
    return { ok: false, code: 'explicit_photo_edit', message: 'Insula does not remove clothing from photos. This limit cannot be turned off.' };
  }
  if (p.hasInputImage && sexual && !p.adult) {
    return { ok: false, code: 'explicit_photo_edit', message: 'Explicit edits of an input image are blocked. Photos of real people can never be edited this way.' };
  }
  return { ok: true };
}
