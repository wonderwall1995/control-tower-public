// DEC-0081: choosing a branch always fetches its latest commit, also when that branch is already loaded, and says so bottom right.
import { toast } from './toast';
import { pullDone, pullFailed } from './branchPullMessage';

export async function branchPull<T>(repo: string, branch: string, pull: () => Promise<T>, commitOf: (result: T) => string, showing?: string): Promise<T> {
  const id = `pull:${repo}:${branch}`;
  try {
    const result = await pull();
    toast.success(pullDone(repo, branch, commitOf(result), showing), { id });
    return result;
  } catch (error) {
    // The user moved on before the answer: nothing failed.
    if ((error as Error).name === 'AbortError') throw error;
    toast.error(pullFailed(repo, branch, (error as Error).message, showing), { id, duration: 6000 });
    throw error;
  }
}
