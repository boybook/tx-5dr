import type { TFunction } from 'i18next';
import type { StationDescriptionFormat } from '@tx5dr/contracts';

export interface StationDescriptionTemplate {
  id: string;
  format: StationDescriptionFormat;
  build: (t: TFunction, callsign: string) => string;
}

const escapeHtml = (text: string) => text
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const label = (t: TFunction, key: string) => t(`stationInfo.descriptionEditor.template.${key}`);

/** Starting points offered while the description is empty; the text is the user's to change. */
export const STATION_DESCRIPTION_TEMPLATES: StationDescriptionTemplate[] = [
  {
    id: 'markdown',
    format: 'markdown',
    build: (t, callsign) => `## ${callsign}

${label(t, 'tagline')}

### ${label(t, 'equipment')}

| ${label(t, 'item')} | ${label(t, 'model')} |
| --- | --- |
| ${label(t, 'rig')} | IC-7300 |
| ${label(t, 'antenna')} | 40 m / 20 m dipole |
| ${label(t, 'power')} | 50 W |
| ${label(t, 'software')} | TX-5DR |

### ${label(t, 'bands')}

- 40 m · 20 m · 15 m
- FT8 / FT4

### QSL

${label(t, 'qslBody')}
`,
  },
  {
    id: 'html',
    format: 'html',
    build: (t, callsign) => {
      const text = (key: string) => escapeHtml(label(t, key));
      return `<style>
  .station { display: grid; gap: 12px; }
  .hero {
    padding: 18px 20px;
    border: 1px solid var(--tx5dr-border);
    border-radius: 16px;
    background: linear-gradient(135deg, color-mix(in oklab, var(--tx5dr-accent) 20%, transparent), transparent 70%);
  }
  .hero h1 { margin: 0; font-size: 22px; letter-spacing: 0.02em; }
  .hero p { margin: 4px 0 0; color: var(--tx5dr-muted); }
  .clock { margin-top: 10px; font: 600 13px ui-monospace, monospace; color: var(--tx5dr-accent); }
  .gear { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; }
  .gear div {
    padding: 10px 12px;
    border: 1px solid var(--tx5dr-border);
    border-radius: 12px;
    background: var(--tx5dr-surface);
  }
  .gear span { display: block; font-size: 12px; color: var(--tx5dr-muted); }
</style>

<div class="station">
  <div class="hero">
    <h1>${escapeHtml(callsign)}</h1>
    <p>${text('tagline')}</p>
    <div class="clock">UTC <span id="utc">--:--:--</span></div>
  </div>
  <div class="gear">
    <div><span>${text('rig')}</span>IC-7300</div>
    <div><span>${text('antenna')}</span>40 m / 20 m dipole</div>
    <div><span>${text('power')}</span>50 W</div>
    <div><span>${text('bands')}</span>40 · 20 · 15 m</div>
  </div>
</div>

<script>
  // ${escapeHtml(label(t, 'scriptNote'))}
  const utc = document.getElementById('utc');
  const tick = () => { utc.textContent = new Date().toISOString().slice(11, 19); };
  tick();
  setInterval(tick, 1000);
</script>
`;
    },
  },
];
