import { XmlDownloadConfig, XmlDownloadResult, XmlUnavailableError, XmlUtils } from "../xml-utils.js";
import { sourceRefFor } from "../source-ref.js";

/**
 * Mock implementation of XmlUtils for testing
 */
export class MockXmlUtils {
  private static mockData: Map<string, any> = new Map();
  private static fromCacheData: Map<string, any> = new Map();
  private static shouldThrowError = false;
  private static errorMessage = "Mock error";
  private static missingIs404 = false;

  /**
   * Answer URLs with no mock data like a missing file (an error with status 404)
   * instead of returning empty data.
   */
  static setMissingAs404(on: boolean): void {
    this.missingIs404 = on;
  }

  static setMockData(url: string, data: any): void {
    this.mockData.set(url, data);
  }

  static setMockDataFromCache(url: string, data: any): void {
    this.fromCacheData.set(url, data);
  }

  /**
   * Configure whether the mock should throw an error
   */
  static setShouldThrowError(
    shouldThrow: boolean,
    message: string = "Mock error",
  ): void {
    this.shouldThrowError = shouldThrow;
    this.errorMessage = message;
  }

  /**
   * Reset all mock state
   */
  static reset(): void {
    this.mockData.clear();
    this.fromCacheData.clear();
    this.shouldThrowError = false;
    this.errorMessage = "Mock error";
    this.missingIs404 = false;
  }

  /**
   * Mock implementation of downloadXml
   */
  static async downloadXml<T = any>(
    config: XmlDownloadConfig,
  ): Promise<XmlDownloadResult<T>> {
    if (this.shouldThrowError) {
      throw new Error(this.errorMessage);
    }

    const { url } = config;
    // Mock data may be raw XML (a real file, parsed like production) or an already-parsed object
    const respond = (raw: any, fromCache: boolean): XmlDownloadResult<T> => {
      const body = typeof raw === "string" ? raw : JSON.stringify(raw);
      if (typeof raw === "string" && config.accept && !config.accept(raw)) throw new XmlUnavailableError(url);
      const data = typeof raw === "string" && config.parseXml ? XmlUtils.parse<T>(raw) : raw;
      return { data, fromCache, url, source: sourceRefFor(url, body) };
    };

    if (this.fromCacheData.has(url)) return respond(this.fromCacheData.get(url), true);
    if (this.mockData.has(url)) return respond(this.mockData.get(url), false);
    if (this.missingIs404) throw Object.assign(new Error(`HTTP 404: Not Found`), { status: 404 });

    // Return empty data if no specific mock data
    return {
      data: {} as T,
      fromCache: false,
      url,
      source: sourceRefFor(url, ""),
    };
  }
}
