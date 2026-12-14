export const LANGS = ['uz', 'ru', 'en'];
export const pickLang = (v) => (LANGS.includes(v) ? v : 'uz');
/** {uz,ru,en} dan tanlangan tilni olish (yo'q bo'lsa uz → en) */
export const tx = (obj, lang = 'uz') => (obj && typeof obj === 'object' ? obj[lang] || obj.uz || obj.en || '' : String(obj ?? ''));
