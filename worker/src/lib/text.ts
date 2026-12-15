// Text that people type into the panel and that the panel shows back to others.

/**
 * Control characters (U+0000 to U+001F and U+007F), and the characters that change the direction
 * of the text around them (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069). A name
 * with one of them could make the sentence it sits in, such as a confirmation, read differently
 * from what the button does.
 */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const CONTROLS = /[\u0000-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** One line of text without control or direction characters. Every other character, emoji joiners included, stays. */
export function withoutControls(text: string): string {
  return text.replace(CONTROLS, "");
}
