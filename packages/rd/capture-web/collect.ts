import type { ElementKind, ElementStyle, RecordedElement, ScreenRecord } from '../compare/index.ts';

export interface CollectOptions {
    name: string;
    /** 소유 지도 격자 간격 px */
    step: number;
    /** 비교 제외 선택자 */
    mask: string[];
    capturedAt: string;
    /** 기본 테스트 속성보다 먼저 볼 식별자 속성(예: data-ui-id) */
    idAttributes?: string[];
}

/**
 * 페이지 안에서 화면 구조 기록을 만든다.
 * 테스트 러너가 문자열로 주입하므로 이 함수 밖의 어떤 것도 참조하지 않는다.
 * Cypress처럼 창 객체를 직접 받을 수 있으면 그대로 호출해도 된다.
 */
export function collectScreenRecord(win: Window, options: CollectOptions): ScreenRecord {
    const doc = win.document;
    const TEST_ATTRIBUTES = [...(options.idAttributes ?? []), 'data-testid', 'data-test', 'data-cy', 'data-design-id'];
    const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'title', 'iframe', 'object', 'embed']);
    const IMPLICIT_ROLE: Record<string, string> = {
        button: 'button', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading',
        img: 'img', select: 'combobox', textarea: 'textbox', nav: 'navigation', main: 'main', header: 'banner',
        footer: 'contentinfo', ul: 'list', ol: 'list', li: 'listitem', table: 'table', tr: 'row', td: 'cell', th: 'columnheader',
        form: 'form', dialog: 'dialog', aside: 'complementary', section: 'region', article: 'article', p: 'paragraph',
        progress: 'progressbar', meter: 'meter', hr: 'separator', svg: 'graphics-document',
    };
    const INPUT_ROLE: Record<string, string> = { checkbox: 'checkbox', radio: 'radio', button: 'button', submit: 'button', reset: 'button', range: 'slider', search: 'searchbox' };
    const INTERACTIVE = new Set(['button', 'link', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'option', 'slider', 'combobox', 'textbox', 'searchbox']);
    const round = (value: number) => Math.round(value * 100) / 100;
    const scrollX = win.scrollX;
    const scrollY = win.scrollY;
    const masked = new Set<Element>();
    for (const selector of options.mask)
        doc.querySelectorAll(selector).forEach(element => masked.add(element));

    const roleOf = (element: Element, tag: string): string => {
        const explicit = element.getAttribute('role');
        if (explicit)
            return explicit.trim().split(/\s+/)[0] ?? '';
        if (tag === 'a')
            return element.hasAttribute('href') ? 'link' : '';
        if (tag === 'input')
            return INPUT_ROLE[(element.getAttribute('type') ?? 'text').toLowerCase()] ?? 'textbox';
        return IMPLICIT_ROLE[tag] ?? '';
    };
    const ownText = (element: Element): string => {
        let text = '';
        for (const node of Array.from(element.childNodes)) {
            if (node.nodeType === 3)
                text += node.textContent ?? '';
        }
        text = text.replace(/\s+/g, ' ').trim();
        const tag = element.tagName.toLowerCase();
        if (!text && (tag === 'input' || tag === 'textarea')) {
            const field = element as HTMLInputElement;
            // 비밀번호 값은 기록하지 않고, 체크박스·색·범위 등은 값이 글자로 보이지 않는다.
            const hiddenValue = tag === 'input' && ['password', 'checkbox', 'radio', 'color', 'range', 'file', 'image', 'hidden'].includes(field.type);
            const value = hiddenValue ? '' : field.value;
            text = (value || field.placeholder || '').replace(/\s+/g, ' ').trim();
        }
        return text.length > 200 ? text.slice(0, 200) : text;
    };
    const alphaOf = (color: string): number => {
        if (color === 'transparent')
            return 0;
        const match = /rgba?\(([^)]*)\)/.exec(color);
        if (!match)
            return 1;
        const parts = (match[1] ?? '').split(/[\s,/]+/).filter(Boolean);
        if (parts.length < 4)
            return 1;
        const last = parts[3] ?? '1';
        return last.endsWith('%') ? Number(last.slice(0, -1)) / 100 : Number(last);
    };
    const kindOf = (tag: string, style: CSSStyleDeclaration, text: string): ElementKind | null => {
        if (tag === 'img' || tag === 'picture' || tag === 'video' || tag === 'canvas')
            return 'image';
        if (tag === 'svg')
            return 'vector';
        if (tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'progress' || tag === 'meter')
            return 'control';
        if (text)
            return 'text';
        if (style.backgroundImage && style.backgroundImage !== 'none')
            return 'image';
        const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style.getPropertyValue('border-' + side.toLowerCase() + '-width')) > 0
            && style.getPropertyValue('border-' + side.toLowerCase() + '-style') !== 'none'
            && alphaOf(style.getPropertyValue('border-' + side.toLowerCase() + '-color')) > 0);
        if (alphaOf(style.backgroundColor) > 0 || hasBorder || (style.boxShadow && style.boxShadow !== 'none'))
            return 'box';
        return null;
    };
    const styleOf = (style: CSSStyleDeclaration, opacity: number): ElementStyle => ({
        color: style.color,
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage.length > 300 ? style.backgroundImage.slice(0, 300) : style.backgroundImage,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        fontStyle: style.fontStyle,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
        textAlign: style.textAlign,
        textDecoration: style.textDecorationLine,
        borderWidth: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].join(' '),
        borderStyle: [style.borderTopStyle, style.borderRightStyle, style.borderBottomStyle, style.borderLeftStyle].join(' '),
        borderColor: [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor].join(' '),
        borderRadius: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].join(' '),
        boxShadow: style.boxShadow,
        opacity: round(opacity),
        zIndex: style.zIndex,
        textTransform: style.textTransform,
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' '),
    });

    const elements: RecordedElement[] = [];
    const recordedIndex = new Map<Element, number>();
    const viewportRects: { left: number; top: number; right: number; bottom: number }[] = [];
    type Rect = { left: number; top: number; right: number; bottom: number };
    const isTopLayer = (element: Element): boolean => {
        try {
            return element.matches(':modal') || element.matches(':popover-open');
        }
        catch {
            return false;
        }
    };
    const walk = (element: Element, path: string, parent: number, parentOpacity: number, isMasked: boolean, clip: Rect | null) => {
        const tag = element.tagName.toLowerCase();
        if (SKIP.has(tag))
            return;
        const style = win.getComputedStyle(element);
        if (style.display === 'none')
            return;
        const opacity = parentOpacity * Number(style.opacity || '1');
        if (opacity <= 0)
            return;
        const nowMasked = isMasked || masked.has(element);
        let current = parent;
        const rect = element.getBoundingClientRect();
        if (style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0) {
            const text = ownText(element);
            const role = roleOf(element, tag);
            const testAttribute = TEST_ATTRIBUTES.find(name => element.getAttribute(name));
            // 칠해지는 것이 없어도 식별자가 있거나 조작할 수 있는 요소(아이콘 버튼 등)는 기록한다.
            const kind = kindOf(tag, style, text) ?? (testAttribute || INTERACTIVE.has(role) ? 'control' : null);
            if (kind) {
                const index = elements.length;
                // 접근성 이름: aria-label → aria-labelledby → 연결된 <label> → title → alt
                const labelledBy = (element.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map(id => doc.getElementById(id)?.textContent ?? '').join(' ').trim();
                const labels = 'labels' in element ? Array.from((element as HTMLInputElement).labels ?? []).map(item => item.textContent ?? '').join(' ').trim() : '';
                const label = element.getAttribute('aria-label') || labelledBy || labels || element.getAttribute('title') || element.getAttribute('alt') || '';
                elements.push({
                    index, parent, tag, role, kind,
                    testId: testAttribute ? element.getAttribute(testAttribute) : null,
                    ...(testAttribute && testAttribute !== 'data-testid' ? { testIdAttribute: testAttribute } : {}),
                    ...(label && !nowMasked ? { name: label.replace(/\s+/g, ' ').trim().slice(0, 200) } : {}),
                    id: element.id || null,
                    path,
                    text: nowMasked ? null : text,
                    box: { x: round(rect.left + scrollX), y: round(rect.top + scrollY), w: round(rect.width), h: round(rect.height) },
                    ...(clip && (rect.left < clip.left || rect.top < clip.top || rect.right > clip.right || rect.bottom > clip.bottom)
                        ? { clip: { x: round(clip.left + scrollX), y: round(clip.top + scrollY), w: round(Math.max(0, clip.right - clip.left)), h: round(Math.max(0, clip.bottom - clip.top)) } }
                        : {}),
                    style: styleOf(style, opacity),
                    ...(tag === 'input' || tag === 'select' || tag === 'textarea'
                        ? { control: { type: tag === 'input' ? (element as HTMLInputElement).type : tag, ...(tag === 'input' && (element as HTMLInputElement).type === 'color' ? { color: (element as HTMLInputElement).value } : {}) } }
                        : {}),
                    ...(isTopLayer(element) ? { topLayer: { backdrop: win.getComputedStyle(element, '::backdrop').backgroundColor || 'rgba(0, 0, 0, 0)' } } : {}),
                    visibleRatio: null,
                    masked: nowMasked,
                    unstable: false,
                });
                viewportRects.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
                recordedIndex.set(element, index);
                current = index;
            }
        }
        if (tag === 'svg')
            return;
        // overflow가 visible이 아니면 자식은 이 요소 경계에서 잘린다.
        let childClip = clip;
        if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
            const own = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
            childClip = clip ? { left: Math.max(clip.left, own.left), top: Math.max(clip.top, own.top), right: Math.min(clip.right, own.right), bottom: Math.min(clip.bottom, own.bottom) } : own;
        }
        const counts = new Map<string, number>();
        for (const child of Array.from(element.children)) {
            const childTag = child.tagName.toLowerCase();
            const nth = (counts.get(childTag) ?? 0) + 1;
            counts.set(childTag, nth);
            walk(child, path + '>' + childTag + ':' + nth, current, opacity, nowMasked, childClip);
        }
    };
    if (doc.body)
        walk(doc.body, 'body', -1, 1, false, null);

    // 소유 지도: 격자 점마다 맨 위에 보이는 기록 요소
    const viewWidth = doc.documentElement.clientWidth || win.innerWidth;
    const viewHeight = doc.documentElement.clientHeight || win.innerHeight;
    const step = Math.max(1, Math.floor(options.step));
    const cols = Math.ceil(viewWidth / step);
    const rows = Math.ceil(viewHeight / step);
    const ownerAt = (x: number, y: number): number => {
        let node: Element | null = doc.elementFromPoint(x, y);
        while (node) {
            const index = recordedIndex.get(node);
            if (index !== undefined)
                return index;
            node = node.parentElement;
        }
        return -1;
    };
    const cells: number[] = new Array<number>(cols * rows).fill(-1);
    const visible = new Array<number>(elements.length).fill(0);
    const inside = new Array<number>(elements.length).fill(0);
    const center = (n: number) => n * step + step / 2;
    for (let row = 0; row < rows; row++) {
        const y = Math.min(center(row), viewHeight - 0.5);
        for (let col = 0; col < cols; col++) {
            const x = Math.min(center(col), viewWidth - 0.5);
            const owner = ownerAt(x, y);
            cells[row * cols + col] = owner;
            for (let index = owner; index >= 0; index = elements[index]!.parent) {
                const r = viewportRects[index]!;
                if (x >= r.left && x < r.right && y >= r.top && y < r.bottom)
                    visible[index]!++;
            }
        }
    }
    elements.forEach((element, index) => {
        const r = viewportRects[index]!;
        const left = Math.max(0, r.left);
        const top = Math.max(0, r.top);
        const right = Math.min(viewWidth, r.right);
        const bottom = Math.min(viewHeight, r.bottom);
        if (right <= left || bottom <= top)
            return;
        for (let row = 0; row < rows; row++) {
            const y = Math.min(center(row), viewHeight - 0.5);
            if (y < top || y >= bottom)
                continue;
            for (let col = 0; col < cols; col++) {
                const x = Math.min(center(col), viewWidth - 0.5);
                if (x >= left && x < right)
                    inside[index]!++;
            }
        }
        if (inside[index] === 0) {
            let owner = ownerAt((left + right) / 2, (top + bottom) / 2);
            let seen = false;
            for (; owner >= 0; owner = elements[owner]!.parent)
                seen ||= owner === index;
            element.visibleRatio = seen ? 1 : 0;
        }
        else
            element.visibleRatio = round(visible[index]! / inside[index]!);
    });

    return {
        schema: 'rusty-design/screen-record',
        version: 1,
        name: options.name,
        capturedAt: options.capturedAt,
        environment: {
            userAgent: win.navigator.userAgent,
            viewport: { width: win.innerWidth, height: win.innerHeight },
            devicePixelRatio: win.devicePixelRatio,
            url: win.location.href,
        },
        document: { width: doc.documentElement.scrollWidth, height: doc.documentElement.scrollHeight, scrollX, scrollY },
        elements,
        ownership: { step, cols, rows, cells },
    };
}

/** 캡처 동안 화면을 고정한다: 애니메이션·트랜지션·캐럿을 멈추고 맨 위 요소 판정을 위해 pointer-events를 켠다. */
export function stabilizePage(win: Window): void {
    const doc = win.document;
    if (!doc.getElementById('rusty-design-capture-style')) {
        const style = doc.createElement('style');
        style.id = 'rusty-design-capture-style';
        style.textContent = '*,*::before,*::after{transition:none!important;caret-color:transparent!important;pointer-events:auto!important;scroll-behavior:auto!important}';
        doc.head.appendChild(style);
    }
    for (const animation of doc.getAnimations()) {
        const timing = animation.effect?.getTiming();
        if (timing && timing.iterations !== Infinity)
            animation.finish();
        else
            animation.cancel();
    }
}

export function restorePage(win: Window): void {
    win.document.getElementById('rusty-design-capture-style')?.remove();
}
