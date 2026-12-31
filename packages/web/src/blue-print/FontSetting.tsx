import { useState } from 'react';
import { fontFamily, useCodeStyle } from './codeStyle';

type LocalFonts = { queryLocalFonts?: () => Promise<{ family: string }[]> };

/** Settings › BP: the font of the code view, picked from the fonts installed on this PC. */
export function FontSetting() {
  const [style, setStyle, saveError] = useCodeStyle();
  const [fonts, setFonts] = useState<string[]>();
  const [message, tell] = useState('');
  async function load() {
    const ask = (window as unknown as LocalFonts).queryLocalFonts;
    if (!ask) return tell('이 브라우저는 글꼴 목록을 읽지 못합니다. 글꼴 이름을 직접 입력하세요.');
    try {
      // The browser asks for permission the first time.
      const found = [...new Set((await ask.call(window)).map((font) => font.family))].sort((a, b) => a.localeCompare(b));
      setFonts(found);
      tell(found.length ? '' : '글꼴을 읽지 못했습니다. 브라우저의 글꼴 접근 권한을 확인하세요.');
    } catch {
      tell('글꼴 접근이 거부되었습니다. 주소창의 권한 설정에서 허용하거나 이름을 직접 입력하세요.');
    }
  }
  return (
    <section className="bp-font-setting" data-ui-id="settings.bp.font" data-ui-info="코드를 보는 폰트 변경">
      <h3>코드를 보는 폰트 변경</h3>
      <p className="settings-note">이 PC에 설치된 글꼴을 씁니다. 고르면 바로 적용되고 `.local` 설정에 저장합니다. 지금: {style.font || '기본(Consolas)'}</p>
      <div className="bp-font-row">
        <button type="button" onClick={() => void load()}>이 PC의 글꼴 불러오기</button>
        <button type="button" disabled={!style.font} onClick={() => setStyle({ font: '' })}>기본값</button>
      </div>
      {fonts && fonts.length > 0 && (
        <select aria-label="설치된 글꼴" value={fonts.includes(style.font) ? style.font : ''} onChange={(e) => setStyle({ font: e.target.value })}>
          <option value="">기본(Consolas)</option>
          {fonts.map((font) => <option key={font} value={font}>{font}</option>)}
        </select>
      )}
      <form className="bp-font-row" onSubmit={(e) => { e.preventDefault(); setStyle({ font: String(new FormData(e.currentTarget).get('font')).trim() }); }}>
        <input name="font" aria-label="글꼴 이름" placeholder="글꼴 이름 직접 입력 (예. D2Coding)" key={style.font} defaultValue={style.font} maxLength={100} />
        <button>적용</button>
      </form>
      {(message || saveError) && <p role="alert">{message || saveError}</p>}
      <pre className="bp-font-sample" style={{ fontFamily: fontFamily(style.font) }}>{'const 잔액 = account.balance ?? 0; // 0O 1lI {} =>'}</pre>
    </section>
  );
}
