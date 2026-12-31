import type { DesignNode } from '@wonderwall1995/control-tower-rd/core';

/** 사용자 이름은 그대로 두고, 현재 페이지에서 비어 있는 자동 이름을 고른다. */
export function numberedNode(node: DesignNode, nodes: readonly DesignNode[], base = node.name): DesignNode {
    const names = new Set(nodes.map(item => item.name));
    let number = 1;
    while (names.has(base + ' ' + number)) number++;
    return { ...node, name: base + ' ' + number };
}
