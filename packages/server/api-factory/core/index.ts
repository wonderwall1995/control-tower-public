export * from "./contract.ts";
export { canonicalJson, sortBy } from "./canonical.ts";
export { classifyGeneric, isSourceFile } from "./classify.ts";
export { analyze, ENGINE_VERSION, type Adapter, type AdapterContext, type AdapterResult } from "./engine.ts";
export { diffNameStatus, gitRepoView, resolveCommit, type RawChange, type RepoView } from "./git.ts";
export {
  DEFAULT_MAX_IMPORT_DEPTH,
  diffOperations,
  fromGraphAdapter,
  Graph,
  GraphBuilder,
  nodeId,
  propagate,
  type EdgeKind,
  type GraphAdapter,
  type GraphEdge,
  type GraphNode,
  type NodeKind,
  type OperationDiff,
  type Propagation,
  type PropagationOptions,
} from "./graph.ts";
export { diffSpecs, fromSpecAdapter, typeRef, type SpecAdapter, type SpecBuild, type SpecItem, type SpecModel } from "./spec.ts";
