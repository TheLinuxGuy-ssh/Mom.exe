/**
 * Renders the app icons (the manifest's and iOS's) from `static/favicon.svg`.
 *
 *   npm run icons
 *
 * The favicon is a mug on a transparent square. Home screens want something different from it:
 * iOS fills transparency with black, and Android's adaptive icons crop the artwork to a circle or
 * squircle and only promise the middle 80% survives. So each size is the same mug, centred, on the
 * app's cream, at a scale chosen for where it is going to be shown.
 *
 *   icon-192 / icon-512      purpose "any": the mug large, on cream
 *   icon-maskable-512        purpose "maskable": the mug small enough to stay inside the safe zone
 *   apple-touch-icon (180)   iOS: opaque, since iOS has no idea what to do with alpha
 */
import { Resvg } from '@resvg/resvg-js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/** the app's `--color-cream`, and the manifest's background and theme colour */
const CREAM = '#fff4dc';

/**
 * Where the artwork sits inside the favicon's 64x64 box, measured from its strokes: x runs 6 to 60
 * and y runs 8 to 50 (the steam at the top, the cup's bottom edge, the handle on the right). The
 * mug is not centred in its own viewBox, so centring the box would leave it visibly off to one side.
 */
const ART_CENTRE = { x: 33, y: 29 };
const ART_HALF_DIAGONAL = Math.hypot(27, 21);

const favicon = readFileSync('static/favicon.svg', 'utf8');
const inner = favicon.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');

/** `fill` is the share of the icon's width the artwork's long diagonal may cover */
export function iconSvg(size: number, fill: number): string {
	const scale = (size * fill) / (2 * ART_HALF_DIAGONAL);
	const tx = size / 2 - ART_CENTRE.x * scale;
	const ty = size / 2 - ART_CENTRE.y * scale;
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
		`<rect width="${size}" height="${size}" fill="${CREAM}"/>` +
		`<g transform="translate(${tx.toFixed(3)} ${ty.toFixed(3)}) scale(${scale.toFixed(4)})">${inner}</g>` +
		`</svg>`
	);
}

const targets: { file: string; size: number; fill: number }[] = [
	{ file: 'static/icons/icon-192.png', size: 192, fill: 0.74 },
	{ file: 'static/icons/icon-512.png', size: 512, fill: 0.74 },
	// the safe zone is the middle 80%, a circle of radius 40% of the width, so the artwork's
	// whole diagonal has to fit in 80% of the width: 0.62 leaves a margin inside that
	{ file: 'static/icons/icon-maskable-512.png', size: 512, fill: 0.62 },
	{ file: 'static/apple-touch-icon.png', size: 180, fill: 0.74 }
];

mkdirSync('static/icons', { recursive: true });
for (const t of targets) {
	const png = new Resvg(iconSvg(t.size, t.fill), { fitTo: { mode: 'width', width: t.size } }).render().asPng();
	writeFileSync(t.file, png);
	console.log(`${t.file} (${png.length} bytes, ${t.size}x${t.size})`);
}
