import type { BenchProvider, BenchProviderConfig, BenchRecord } from './types';

export class ZeroevalProvider implements BenchProvider {
  name: string;
  private baseUrl: string;
  private apiKey: string;

  constructor(config: BenchProviderConfig) {
    this.name = config.name;
    this.baseUrl = config.baseUrl;
    this.apiKey = config.apiKey;
  }

  async fetchBenches(aliases: string[]): Promise<BenchRecord[]> {
    // This provider will fetch and normalize scores as requested.
    // In a real implementation, we would perform API calls here.
    return [];
  }

  async listCategories(): Promise<string[]> {
    return ['coding'];
  }
}
