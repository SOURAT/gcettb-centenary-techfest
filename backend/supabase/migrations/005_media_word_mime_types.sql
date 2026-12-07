-- Notice attachments may be Word documents. SVG stays blocked on purpose (scriptable).
update storage.buckets
set allowed_mime_types = array[
  'image/jpeg','image/png','image/webp','application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
where id = 'media';
