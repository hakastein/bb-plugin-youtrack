export class ThreadPickerBridge {
  private readonly openers = new Map<string, () => void>();

  register(threadId: string, opener: () => void): () => void {
    this.openers.set(threadId, opener);
    return () => {
      if (this.openers.get(threadId) === opener) {
        this.openers.delete(threadId);
      }
    };
  }

  open(threadId: string): boolean {
    const opener = this.openers.get(threadId);
    if (!opener) return false;
    opener();
    return true;
  }
}

export const threadPickerBridge = new ThreadPickerBridge();
