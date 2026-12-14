// Stands in for apps/api's StorageService (Cloudflare R2): keeps objects in
// memory and records deletes, so tests can assert what was stored or removed.

export class FakeStorage {
  objects = new Map<string, { body: Buffer; contentType: string }>();
  deleted: string[] = [];

  async upload(params: {
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<{ key: string }> {
    this.objects.set(params.key, { body: params.body, contentType: params.contentType });
    return { key: params.key };
  }

  async getSignedUrl(key: string, _ttlSeconds = 3600): Promise<string> {
    return `https://storage.test/${key}`;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
    this.deleted.push(key);
  }

  async exists(key: string): Promise<boolean> {
    return this.objects.has(key);
  }

  reset(): void {
    this.objects.clear();
    this.deleted = [];
  }
}
