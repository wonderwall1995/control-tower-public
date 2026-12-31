import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleText, carve, dedent, formLines, isForm, linkLines } from './marks.ts';

const file = [
  'import React from "react";', //                                  1
  'import {', //                                                    2
  '  Interpreter,', //                                              3
  '} from "xstate";', //                                            4
  '', //                                                            5
  '/** One choice. `balance` only for own accounts. */', //         6
  'export interface AccountChoice {', //                            7
  '  id: string;', //                                               8
  '  balance?: number;', //                                         9
  '}', //                                                           10
  '', //                                                            11
  'export const toChoice = (a: {', //                               12
  '  id: string;', //                                               13
  '}): AccountChoice => ({ id: a.id });', //                        14
  '', //                                                            15
  'type Kind =', //                                                 16
  "  | 'a'", //                                                     17
  "  | 'b';", //                                                    18
  'export { toChoice };', //                                        19
].join('\n');
const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b);

test('imports are links, type declarations are forms, code that runs is neither', () => {
  assert.deepEqual(sorted(linkLines('a.tsx', file)), [1, 2, 3, 4]);
  assert.deepEqual(sorted(linkLines('a.ts', 'export * from "./x";\nconst m = import("./y");')), [1]);
  assert.deepEqual(sorted(formLines('a.tsx', file)), [7, 8, 9, 10, 16, 17, 18]);
  assert.equal(isForm('a.tsx', file, { start: 6, end: 10 }), true);
  assert.equal(isForm('a.tsx', file, { start: 12, end: 14 }), false);
  assert.equal(linkLines('a.md', file).size, 0);
});

test('a selection loses its link lines', () => {
  const links = linkLines('a.tsx', file);
  assert.deepEqual(carve(file, { start: 1, end: 10 }, links), [{ start: 6, end: 10 }]);
  assert.deepEqual(carve(file, { start: 1, end: 4 }, links), []);
});

test('bundled pieces keep blank rows, mark skipped code and line up on the left', () => {
  assert.equal(dedent('    a\n      b\n\n    c'), 'a\n  b\n\nc');
  const code = 'class A {\n  one() {}\n\n  two() {}\n  skipped() {}\n  three() {}\n}';
  const part = (start: number) => ({ start, end: start, code: code.split('\n')[start - 1] });
  assert.equal(bundleText([part(4), part(2)], code), 'one() {}\n\ntwo() {}');
  assert.equal(bundleText([part(4), part(6)], code), 'two() {}\n⋯ 생략\nthree() {}');
  assert.equal(bundleText([part(2), part(4)], null), 'one() {}\n⋯ 생략\ntwo() {}');
});
