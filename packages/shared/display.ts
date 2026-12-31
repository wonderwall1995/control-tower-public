// Right sidebar width limits shared by every page (REQ-0024), and by the server that keeps the chosen width (Settings › Display, REQ-0027).
export const RIGHT_DEFAULT = 320, RIGHT_MIN = 240, RIGHT_MAX = 480;

/** Code view text size (px) and line spacing (% of the original gap between lines), REQ-0095. */
export const CODE_SIZE_MIN = 10, CODE_SIZE_MAX = 24;
export const CODE_GAPS = [100, 80, 60, 40, 20];
/** A font installed on this PC, by family name; '' is the default. Characters that would end a CSS value are refused. */
export const CODE_FONT_PATTERN = '^[^"\\\\;{}<>\\n\\r]{0,100}$';
