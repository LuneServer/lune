export interface AutoSaverState<T> {
  /** What the controls show: the stored values with unsaved changes on top. */
  values: T;
  /** Why the last change to a setting couldn't be saved, by setting. */
  errors: Partial<Record<keyof T, string>>;
  saving: boolean;
  /** Counts successful saves, so a "Saved" message can show for each one. */
  saves: number;
}

/**
 * Saves settings as they are changed. The control moves at once and saves run one at a time, so a
 * slow early save can't land after a later one; changes made meanwhile go together in the next
 * save, each setting with its latest value. When a save fails, the settings in it go back to what is
 * stored, with the reason, unless they have been changed again since.
 */
export class AutoSaver<T extends object> {
  private stored: T;
  private pending: Partial<T> = {};
  private sending: Partial<T> = {};
  private state: AutoSaverState<T>;
  private failures = 0;
  private started = 0;
  private listeners = new Set<() => void>();
  private idle: Promise<void> = Promise.resolve();
  private readonly save: (changes: Partial<T>) => Promise<T>;
  private readonly explain: (err: unknown) => string;

  /** `save` sends the changed settings and answers with everything stored afterwards. */
  constructor(initial: T, save: (changes: Partial<T>) => Promise<T>, explain: (err: unknown) => string) {
    this.save = save;
    this.explain = explain;
    this.stored = initial;
    this.state = { values: initial, errors: {}, saving: false, saves: 0 };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): AutoSaverState<T> => this.state;

  /** Take one before asking for the stored values, and hand it to `refresh` with the answer. */
  mark = (): number => (this.state.saving ? -1 : this.started);

  /**
   * Newer stored values, such as a change made in another tab. An answer that a save has overlapped
   * may be from before it, so that one is ignored (false).
   */
  refresh(stored: T, mark: number): boolean {
    if (this.state.saving || mark !== this.started) return false;
    this.stored = stored;
    this.publish({});
    return true;
  }

  set(changes: Partial<T>): void {
    this.pending = { ...this.pending, ...changes };
    const errors = { ...this.state.errors };
    for (const key of Object.keys(changes) as (keyof T)[]) delete errors[key];
    this.publish({ errors });
    if (!this.state.saving) this.idle = this.run();
  }

  /** Waits for the saves still going; true if none of them failed (failures already shown don't count). */
  async settled(): Promise<boolean> {
    const before = this.failures;
    await this.idle;
    return this.failures === before;
  }

  private async run(): Promise<void> {
    while (Object.keys(this.pending).length > 0) {
      this.started += 1;
      this.sending = this.pending;
      this.pending = {};
      this.publish({ saving: true });
      try {
        this.stored = await this.save(this.sending);
        this.sending = {};
        this.publish({ saves: this.state.saves + 1 });
      } catch (err) {
        this.failures += 1;
        const errors = { ...this.state.errors };
        const reason = this.explain(err);
        for (const key of Object.keys(this.sending) as (keyof T)[]) {
          if (!(key in this.pending)) errors[key] = reason;
        }
        this.sending = {};
        this.publish({ errors });
      }
    }
    this.publish({ saving: false });
  }

  private publish(next: Partial<AutoSaverState<T>>): void {
    this.state = { ...this.state, ...next, values: { ...this.stored, ...this.sending, ...this.pending } };
    for (const listener of this.listeners) listener();
  }
}
