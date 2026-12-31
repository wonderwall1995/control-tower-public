import type { ReactNode } from 'react';

type Props = { id: string; title: string; children: ReactNode };

export default function SidebarPanel({ id, title, children }: Props) {
  const titleId = `${id}-title`;
  return <section className="sidebar-panel" role="group" aria-labelledby={titleId} data-ui-id={id} data-ui-info={`${title} 그룹의 반투명 외곽·Bloom`}>
    <div className="sidebar-panel-surface" data-ui-id={`${id}.surface`} data-ui-info="그룹 전체를 감싸는 배경 패널">
      <h2 className="sidebar-panel-title" id={titleId} data-ui-id={`${id}.title`} data-ui-info="패널 내부 그룹 제목·8pt">{title}</h2>
      <div className="sidebar-panel-buttons" data-ui-id={`${id}.buttons`} data-ui-info="그룹에 속한 개별 버튼 영역">{children}</div>
    </div>
  </section>;
}
