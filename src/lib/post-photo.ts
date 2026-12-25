// The one picture that stands for a news post: its own cover, else a related photo
// the school already shows on the site (then marked as an archive photo).
import type { ImageMetadata } from 'astro';
import { photo, altFor } from './photos';

export interface PostPhoto { src: ImageMetadata; alt: string; archive: boolean }

export function postPhoto(d: { title: string; cover?: ImageMetadata; cover_alt?: string; library_photo?: string }): PostPhoto | undefined {
  if (d.cover) return { src: d.cover, alt: d.cover_alt?.trim() || d.title, archive: false };
  const src = d.library_photo ? photo(d.library_photo) : undefined;
  return src && { src, alt: altFor(d.library_photo!, 'Hoạt động tại Trường Mầm non Newton'), archive: true };
}
