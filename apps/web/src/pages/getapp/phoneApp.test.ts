import { describe, expect, it } from 'vitest';
import { guideFor } from './phoneApp';

const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const ANDROID = 'Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko)';

describe('guideFor', () => {
  it.each([
    ['iphone-safari', `${IOS} Version/26.1 Mobile/15E148 Safari/604.1`, 5],
    ['ipad-safari', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15', 5],
    ['ios-chrome', `${IOS} CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 5],
    ['ios-other', `${IOS} FxiOS/146.0 Mobile/15E148 Safari/605.1.15`, 5],
    ['ios-other', `${IOS} Version/26.0 EdgiOS/143.0.0.0 Mobile/15E148 Safari/604.1`, 5],
    ['ios-other', `${IOS} Mobile/15E148 Instagram 400.0`, 5],
    ['android-chrome', `${ANDROID} Chrome/143.0.0.0 Mobile Safari/537.36`, 5],
    ['android-samsung', `${ANDROID} SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, 5],
    ['android-firefox', 'Mozilla/5.0 (Android 16; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0', 5],
    ['android-other', `${ANDROID} Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36 Instagram 400.0`, 5],
    ['android-other', `${ANDROID} Chrome/143.0.0.0 Mobile Safari/537.36 EdgA/143.0.0.0`, 5],
  ])('%s', (kind, userAgent, maxTouchPoints) => {
    expect(guideFor({ userAgent, maxTouchPoints })).toBe(kind);
  });
});
