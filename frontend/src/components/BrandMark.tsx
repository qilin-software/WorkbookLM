import { useId, useMemo, type CSSProperties } from 'react';
import artwork from '../../../resources/icon/icon.svg?raw';
import { PRODUCT_NAME } from '../lib/brand';
import './BrandMark.css';

// 仅内联随构建导入的 C3 母版。为每个实例隔离渐变、书本轮廓和笔迹蒙版。
const layers = artwork.slice(artwork.indexOf('>') + 1, artwork.lastIndexOf('</svg>'));

interface BrandMarkProps {
  size: number;
  drawing?: boolean;
}

export function BrandMark({ size, drawing = false }: BrandMarkProps): JSX.Element {
  const prefix = 'book' + useId().replace(/:/g, '') + '-';
  const art = useMemo(() => ({ __html: layers.replace(/(id="|href="#|url\(#)/g, '$1' + prefix) }), [prefix]);
  return (
    <svg
      className={drawing ? 'brand-mark-svg is-drawing' : 'brand-mark-svg'}
      width={size}
      height={size}
      viewBox="0 0 256 256"
      role="img"
      aria-label={PRODUCT_NAME}
      focusable="false"
      style={{ '--brand-mask': `url(#${prefix}trace)` } as CSSProperties}
    >
      {drawing && (
        <defs>
          <mask id={prefix + 'trace'} maskUnits="userSpaceOnUse" x="0" y="0" width="256" height="256">
            <path fill="none" stroke="white" strokeWidth="40" strokeLinecap="round" strokeDasharray="368"
              d="M44 94C58 148 72 187.5 93 187.5C113 187.5 115 109 133 109C150 109 152 159 169 159C187.5 159 194.5 118 208 72" />
          </mask>
        </defs>
      )}
      <g dangerouslySetInnerHTML={art} />
    </svg>
  );
}
