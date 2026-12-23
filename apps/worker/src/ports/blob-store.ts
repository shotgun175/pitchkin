/** One receipt database, which keeps the bytes of files in parts. */
export interface BlobStore {
  /** Stores bytes of a file from a part on, and gives how many parts it wrote. */
  put(
    fileId: string,
    ownerId: string,
    firstPart: number,
    bytes: Uint8Array,
    now: number,
  ): Promise<number>;
  /** The bytes of some parts of a file, or null when they are not there. */
  get(fileId: string, firstPart: number, parts: number): Promise<Uint8Array | null>;
  /** Deletes every part of some files, and gives how many there were. Files without parts are no error. */
  remove(fileIds: readonly string[]): Promise<number>;
}

/** The receipt database of a slot, or null when this Worker has none for it. */
export type BlobStores = (slot: number) => BlobStore | null;
