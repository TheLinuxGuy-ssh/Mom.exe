import { describe, expect, it } from 'vitest';
import { installMode, isIos } from './install';

const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
// iPadOS asking for the desktop site: the user agent says Mac
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';

describe('isIos', () => {
	it('knows an iPhone and an iPad by their user agent', () => {
		expect(isIos({ userAgent: IPHONE })).toBe(true);
		expect(isIos({ userAgent: IPAD })).toBe(true);
	});

	it('knows an iPad that says it is a Mac, by its touch screen', () => {
		expect(isIos({ userAgent: IPAD_DESKTOP, platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
	});

	it('does not take a real Mac, or anything else, for one', () => {
		expect(isIos({ userAgent: CHROME, platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
		expect(isIos({ userAgent: ANDROID, platform: 'Linux armv8l', maxTouchPoints: 5 })).toBe(false);
		expect(isIos({ userAgent: CHROME })).toBe(false);
	});
});

describe('installMode', () => {
	const base = { standalone: false, canPrompt: false, userAgent: CHROME };

	it('is installed when it already runs as an app, whatever else is true', () => {
		expect(installMode({ ...base, standalone: true })).toBe('installed');
		expect(installMode({ ...base, standalone: true, canPrompt: true })).toBe('installed');
		expect(installMode({ ...base, standalone: true, userAgent: IPHONE })).toBe('installed');
	});

	it('offers the button when the browser has an install waiting', () => {
		expect(installMode({ ...base, canPrompt: true })).toBe('prompt');
		expect(installMode({ ...base, canPrompt: true, userAgent: ANDROID })).toBe('prompt');
	});

	it('explains the Share sheet on iOS, where there is no button to offer', () => {
		expect(installMode({ ...base, userAgent: IPHONE })).toBe('ios');
		expect(installMode({ ...base, userAgent: IPAD_DESKTOP, platform: 'MacIntel', maxTouchPoints: 5 })).toBe('ios');
	});

	it('points anyone else at the browser menu', () => {
		expect(installMode(base)).toBe('manual');
		expect(installMode({ ...base, userAgent: ANDROID })).toBe('manual');
	});
});
