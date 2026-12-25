/**
 * The hashes of the files that have none in their name, as `path:sha256` with commas in between. The build
 * writes them over this mark in the finished worker, because it makes some of these files only at its end.
 */
export const STAMP = 'pk-stamp';
