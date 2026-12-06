import { useEffect, useState } from 'react';

/**
 * Konva measures and wraps text once, when a text node's attributes are set, and a
 * repaint reuses those lines. The canvas fonts are web fonts that the browser only
 * fetches on first use, so the first layout is measured with a fallback font: a word
 * that fits in Caveat can be broken (e.g. "Signatur" + "e") and the cut part dropped.
 *
 * Family names sync with `getSignatureFontFamily`, `konvaTextFontFamily` and app.css.
 */
const CANVAS_FONT_FAMILIES = new Set([
  'Caveat',
  'Noto Sans',
  'Noto Sans Korean',
  'Noto Sans Japanese',
  'Noto Sans Chinese',
]);

// The CJK files are about 10 MB each, so they are left to load on first use; the
// `loadingdone` listener re-lays the page out when they arrive.
const EAGER_CANVAS_FONTS = ['16px Caveat', '16px "Noto Sans"'];

let hasRequestedCanvasFonts = false;

const requestCanvasFonts = () => {
  if (hasRequestedCanvasFonts) {
    return;
  }

  hasRequestedCanvasFonts = true;

  for (const font of EAGER_CANVAS_FONTS) {
    document.fonts.load(font).catch(() => undefined);
  }
};

const isCanvasFontFace = (fontFace: FontFace) => CANVAS_FONT_FAMILIES.has(fontFace.family.replace(/^["']|["']$/g, ''));

/**
 * A counter that goes up each time a canvas font finishes loading. Use it as an effect
 * dependency to lay the canvas out again. Each font face loads at most once per
 * document, so this changes at most once per face in `CANVAS_FONT_FAMILIES`.
 */
export const useCanvasFontsVersion = () => {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const onLoadingDone = (event: Event) => {
      if (event instanceof FontFaceSetLoadEvent && event.fontfaces.some(isCanvasFontFace)) {
        setVersion((current) => current + 1);
      }
    };

    document.fonts.addEventListener('loadingdone', onLoadingDone);

    requestCanvasFonts();

    return () => {
      document.fonts.removeEventListener('loadingdone', onLoadingDone);
    };
  }, []);

  return version;
};
