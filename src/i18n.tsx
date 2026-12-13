import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ExpressionId, MotionId, PartRole } from './types/rig';

export type Locale = 'zh' | 'en';

const STORAGE_KEY = 'nano_live2d_lang_v1';

function loadInitialLocale(): Locale {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // ignore storage restriction
  }
  return 'zh';
}

interface I18nContextValue {
  locale: Locale;
  isEn: boolean;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  tr: (zh: string, en: string) => string;
}

const I18nContext = createContext<I18nContextValue>({
  locale: 'zh',
  isEn: false,
  setLocale: () => {},
  toggleLocale: () => {},
  tr: (zh) => zh,
});

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [locale, setLocaleState] = useState<Locale>(() => loadInitialLocale());

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocale(locale === 'zh' ? 'en' : 'zh');
  }, [locale, setLocale]);

  useEffect(() => {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
    document.title =
      locale === 'en'
        ? 'NanoLive2D Studio · AI Live2D Rigging & 52-ARKit Mocap'
        : 'NanoLive2D Studio · AI 分层拆件与 52-ARKit 实时面捕';
  }, [locale]);

  const tr = useCallback((zh: string, en: string) => (locale === 'en' ? en : zh), [locale]);

  return (
    <I18nContext.Provider value={{ locale, isEn: locale === 'en', setLocale, toggleLocale, tr }}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}

export const EXPR_LABELS: Record<ExpressionId, { zh: string; en: string }> = {
  normal: { zh: '默认', en: 'Normal' },
  happy: { zh: '开心', en: 'Happy' },
  troubled: { zh: '委屈', en: 'Troubled' },
  tsun: { zh: '傲娇', en: 'Tsun' },
  wink: { zh: '眨眼', en: 'Wink' },
  surprised: { zh: '惊喜', en: 'Surprised' },
  shy_puff: { zh: '害羞', en: 'Shy' },
  sleepy: { zh: '困倦', en: 'Sleepy' },
  smirk: { zh: '坏笑', en: 'Smirk' },
};

export const MOTION_LABELS: Record<MotionId, { zh: string; en: string }> = {
  nod: { zh: '点头', en: 'Nod' },
  tilt: { zh: '歪头', en: 'Tilt' },
  talk: { zh: '说话', en: 'Talk' },
  breeze: { zh: '微风', en: 'Breeze' },
  bounce: { zh: '跳跃', en: 'Bounce' },
};

const PART_ROLE_EN: Partial<Record<PartRole, string>> = {
  back_hair: 'Back Hair',
  twin_tail_r: 'Twin-Tail (Left)',
  twin_tail_l: 'Twin-Tail (Right)',
  arm_r: 'Arm & Sleeve (Left)',
  arm_l: 'Arm & Sleeve (Right)',
  body: 'Torso & Outfit',
  neck_shadow: 'Neck Cast Shadow',
  ear_r: 'Ear (Left)',
  ear_l: 'Ear (Right)',
  head_base: 'Face Skin Base',
  nose: 'Nose',
  eye_r_sclera: 'Eye Sclera (Left)',
  eye_l_sclera: 'Eye Sclera (Right)',
  eye_r_iris: 'Eye Iris (Left)',
  eye_l_iris: 'Eye Iris (Right)',
  eye_r_highlight_sub: 'Eye Sub-Highlight (L)',
  eye_l_highlight_sub: 'Eye Sub-Highlight (R)',
  eye_r_highlight_main: 'Eye Highlight (L)',
  eye_l_highlight_main: 'Eye Highlight (R)',
  eye_r_lashes_lower: 'Lower Lashes (L)',
  eye_l_lashes_lower: 'Lower Lashes (R)',
  eye_r_lashes_upper: 'Upper Lashes (L)',
  eye_l_lashes_upper: 'Upper Lashes (R)',
  eye_r_crease: 'Eyelid Crease (L)',
  eye_l_crease: 'Eyelid Crease (R)',
  eye_r_closed: 'Closed Eye Arc (L)',
  eye_l_closed: 'Closed Eye Arc (R)',
  mouth_cavity: 'Mouth Cavity',
  mouth_tongue: 'Tongue',
  mouth_teeth: 'Upper Teeth',
  mouth_lip_open: 'Open Lips',
  mouth_pout: 'Pout / O-Mouth',
  mouth_closed: 'Closed Mouth',
  brow_r: 'Eyebrow (Left)',
  brow_l: 'Eyebrow (Right)',
  hair_side_r: 'Side Hair (Left)',
  hair_side_l: 'Side Hair (Right)',
  front_hair: 'Front Bangs',
  ahoge: 'Top Ahoge',
  accessory: 'Accessory',
  custom: 'Custom Layer',
};

export function getPartDisplayName(role: PartRole, fallbackZh: string, locale: Locale): string {
  if (locale === 'en') {
    return PART_ROLE_EN[role] || fallbackZh;
  }
  return fallbackZh;
}
