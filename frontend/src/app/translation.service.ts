import { Injectable } from '@angular/core';
import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Observable, throwError } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

export interface TranslationRequest {
  text?: string;
  object?: any;
  strings?: string[];
  targetLanguage: string;
}

interface TranslatableLeaf {
  path: (string | number)[];
  value: string;
}

export interface TranslationResponse {
  translatedText?: string;
  translatedObject?: any;
  sourceLanguage: string;
  targetLanguage: string;
  originalText?: string;
  originalInput?: any;
  cached: boolean;
  processingTime: number;
  rateLimit: {
    remaining: number;
    resetTime: number;
  };
  metadata?: {
    inputType: 'text' | 'object';
    inputSize: number;
    cacheSize: number;
  };
  timestamp?: string;
}

export interface ProductionErrorResponse {
  error: string;
  message: string;
  requestId?: string;
  processingTime?: number;
  retryAfter?: number;
  timeout?: number;
  maxSize?: number;
  supportedLanguages?: string;
}

export interface TranslatedObject {
  [key: string]: string | TranslatedObject;
}

@Injectable({
  providedIn: 'root',
})
export class TranslationService {
  private apiUrl = '/api/translate';
  private healthUrl = '/api/health';
  private httpOptions = {
    headers: new HttpHeaders({
      'Content-Type': 'application/json',
    }),
  };

  constructor(private http: HttpClient) {}

  /**
   * Check API health and get service information
   * @returns Observable with API status and metrics
   */
  checkHealth(): Observable<any> {
    return this.http.get<any>(this.healthUrl, this.httpOptions).pipe(catchError(this.handleError));
  }

  /**
   * Translate a single text string using the enhanced production API
   * @param text - Text to translate
   * @param targetLanguage - Target language code (e.g., 'es', 'fr', 'de')
   * @returns Observable<TranslationResponse>
   */
  translateText(text: string, targetLanguage: string): Observable<TranslationResponse> {
    if (!text || !text.trim()) {
      return throwError(() => new Error('Text cannot be empty'));
    }

    if (!targetLanguage) {
      return throwError(() => new Error('Target language is required'));
    }

    const request: TranslationRequest = {
      text: text.trim(),
      targetLanguage: targetLanguage.toLowerCase(),
    };

    return this.http.post<TranslationResponse>(this.apiUrl, request, this.httpOptions).pipe(
      map((response) => ({
        ...response,
        // Maintain backward compatibility
        translatedText: response.translatedText || '',
        cacheHit: response.cached,
      })),
      catchError(this.handleError),
    );
  }

  /**
   * Translate complex objects using the enhanced production API
   * Supports deep nested structures and maintains non-translatable fields
   * @param obj - Object to translate (supports nested structures)
   * @param targetLanguage - Target language code
   * @returns Promise<TranslationResponse> - Enhanced translation response
   */
  async translateComplexObject(obj: any, targetLanguage: string): Promise<TranslationResponse> {
    if (!targetLanguage) {
      throw new Error('Target language is required');
    }

    if (!obj || (typeof obj !== 'object' && typeof obj !== 'string')) {
      throw new Error('Invalid object provided for translation');
    }

    const request: TranslationRequest = {
      object: obj,
      targetLanguage: targetLanguage.toLowerCase(),
    };

    try {
      const response = await this.http
        .post<TranslationResponse>(this.apiUrl, request, this.httpOptions)
        .toPromise();

      return {
        ...response,
        // Ensure we have the translated object
        translatedObject: response?.translatedObject || response,
      } as TranslationResponse;
    } catch (error: any) {
      throw this.createEnhancedError(error, 'Complex object translation failed');
    }
  }

  /**
   * Translate large objects without risking a serverless timeout.
   * Flattens the object into a flat list of translatable strings client-side,
   * sends them to the API in small concurrent batches, then reassembles the
   * object from the translated strings. Every request is small and fast
   * regardless of how large the overall object is.
   * @param obj - Object to translate (supports nested structures)
   * @param targetLanguage - Target language code
   * @param chunkSize - Strings per request (default: 40)
   * @param concurrency - Concurrent in-flight requests (default: 3)
   * @returns Promise<TranslationResponse>
   */
  async translateObjectChunked(
    obj: any,
    targetLanguage: string,
    chunkSize: number = 40,
    concurrency: number = 3,
  ): Promise<TranslationResponse> {
    if (!targetLanguage) {
      throw new Error('Target language is required');
    }

    if (!obj || typeof obj !== 'object') {
      throw new Error('Invalid object provided for translation');
    }

    const startTime = Date.now();
    const leaves = this.collectTranslatableLeaves(obj);
    const translatedObject = JSON.parse(JSON.stringify(obj));

    if (leaves.length > 0) {
      const chunks: TranslatableLeaf[][] = [];
      for (let i = 0; i < leaves.length; i += chunkSize) {
        chunks.push(leaves.slice(i, i + chunkSize));
      }

      let nextChunkIndex = 0;
      const runWorker = async (): Promise<void> => {
        while (true) {
          const i = nextChunkIndex++;
          if (i >= chunks.length) return;

          const chunk = chunks[i];
          const translations = await this.translateStringsBulk(
            chunk.map((leaf) => leaf.value),
            targetLanguage,
          );
          chunk.forEach((leaf, idx) => {
            this.setAtPath(translatedObject, leaf.path, translations[idx] ?? leaf.value);
          });
        }
      };

      const workers = Array.from({ length: Math.min(concurrency, chunks.length) }, () =>
        runWorker(),
      );
      await Promise.all(workers);
    }

    return {
      translatedObject,
      sourceLanguage: 'auto-detected',
      targetLanguage,
      cached: false,
      processingTime: Date.now() - startTime,
      rateLimit: { remaining: 0, resetTime: 0 },
    } as TranslationResponse;
  }

  /**
   * Translate a flat batch of strings in a single request (server translates
   * them concurrently). Used internally by translateObjectChunked.
   * @param strings - Strings to translate (max 200 per call, matches API limit)
   * @param targetLanguage - Target language code
   * @returns Promise<string[]> - Translations in the same order as input
   */
  async translateStringsBulk(strings: string[], targetLanguage: string): Promise<string[]> {
    if (!strings || strings.length === 0) {
      return [];
    }

    const request: TranslationRequest = {
      strings,
      targetLanguage: targetLanguage.toLowerCase(),
    };

    try {
      const response = await this.http
        .post<{ translations: string[] }>(this.apiUrl, request, this.httpOptions)
        .toPromise();
      return response?.translations ?? strings;
    } catch (error: any) {
      throw this.createEnhancedError(error, 'Bulk string translation failed');
    }
  }

  /**
   * Keys whose entire value (string, object, or array) must never be translated —
   * these hold structural/technical config, not user-facing text.
   * Keep this list in sync with api/translate.js and dev-server.js.
   */
  private readonly NEVER_TRANSLATE_KEYS = new Set([
    'dateFormatAdvanceCondition',
    'advanceCondition',
    'advanceValidation',
    'bulkCodeList',
    'dependOnValue',
    'codeList',
    'autoPopulate',
    'codelistAdvanceCondition',
  ]);

  /**
   * Keys whose string value should always be translated, even if it looks like
   * a short technical token (e.g. "Add") that shouldTranslateLeaf would
   * otherwise skip. Keep this list in sync with api/translate.js and dev-server.js.
   */
  private readonly ALWAYS_TRANSLATE_KEYS = new Set([
    'addButtonLabel',
    'removeButtonLabel',
    'previousButtonLabel',
    'nextButtonLabel',
  ]);

  /**
   * Mirrors the server's shouldTranslateField skip rules (URLs, emails, UUIDs,
   * pure numbers, and short ID-like tokens are left untranslated).
   */
  private shouldTranslateLeaf(value: string): boolean {
    const trimmed = value.trim();
    if (!trimmed) return false;

    const skipPatterns = [
      /^https?:\/\//i,
      /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/,
      /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,
      /^\d+$/,
      /^[a-zA-Z0-9_-]+$/,
    ];

    return !skipPatterns.some((pattern) => pattern.test(trimmed));
  }

  /**
   * Recursively walks an object/array and collects the paths + values of every
   * translatable string leaf, in the same traversal order the server used.
   */
  private collectTranslatableLeaves(
    obj: any,
    leaves: TranslatableLeaf[] = [],
    path: (string | number)[] = [],
  ): TranslatableLeaf[] {
    if (obj === null || obj === undefined) {
      return leaves;
    }

    if (typeof obj === 'string') {
      const currentKey = path.length > 0 ? path[path.length - 1] : undefined;
      const forceTranslate =
        typeof currentKey === 'string' && this.ALWAYS_TRANSLATE_KEYS.has(currentKey);
      if (forceTranslate || this.shouldTranslateLeaf(obj)) {
        leaves.push({ path: [...path], value: obj });
      }
      return leaves;
    }

    if (Array.isArray(obj)) {
      obj.forEach((item, i) => this.collectTranslatableLeaves(item, leaves, [...path, i]));
      return leaves;
    }

    if (typeof obj === 'object') {
      Object.entries(obj).forEach(([key, value]) => {
        if (this.NEVER_TRANSLATE_KEYS.has(key)) {
          return; // skip whole subtree untouched
        }
        this.collectTranslatableLeaves(value, leaves, [...path, key]);
      });
      return leaves;
    }

    return leaves;
  }

  /**
   * Assigns a value into a deep-cloned object at the given path (as produced
   * by collectTranslatableLeaves).
   */
  private setAtPath(obj: any, path: (string | number)[], value: string): void {
    let current = obj;
    for (let i = 0; i < path.length - 1; i++) {
      current = current[path[i]];
    }
    current[path[path.length - 1]] = value;
  }

  /**
   * Test the server's translation capabilities with sample data
   * @param targetLanguage - Target language code
   * @returns Promise<TranslationResponse> - Server test response
   */
  async testServerTranslation(targetLanguage: string = 'es'): Promise<TranslationResponse> {
    const sampleObject = {
      title: 'Welcome to our form',
      description: 'Please fill out the following information',
      fields: {
        name: 'Full Name',
        email: 'Email Address',
        message: 'Your Message',
        submit: 'Submit Form',
      },
      validation: {
        required: 'This field is required',
        invalid: 'Please enter a valid value',
      },
    };

    try {
      return await this.translateComplexObject(sampleObject, targetLanguage);
    } catch (error: any) {
      throw this.createEnhancedError(error, 'Server test failed');
    }
  }

  /**
   * Legacy method - now uses the enhanced API internally
   * Translate all string values in a JSON object
   * @param obj - Object to translate
   * @param targetLanguage - Target language code
   * @returns Promise<TranslatedObject>
   */
  async translateObject(obj: any, targetLanguage: string): Promise<TranslatedObject> {
    if (!obj || typeof obj !== 'object') {
      throw new Error('Invalid object provided for translation');
    }

    if (!targetLanguage) {
      throw new Error('Target language is required');
    }

    try {
      const response = await this.translateComplexObject(obj, targetLanguage);
      return response.translatedObject as TranslatedObject;
    } catch (error) {
      throw new Error(`Object translation failed: ${error}`);
    }
  }

  /**
   * Translate multiple texts in parallel (with rate limiting awareness)
   * @param texts - Array of texts to translate
   * @param targetLanguage - Target language code
   * @param batchSize - Number of concurrent requests (default: 5)
   * @returns Promise<TranslationResponse[]>
   */
  async translateBatch(
    texts: string[],
    targetLanguage: string,
    batchSize: number = 5,
  ): Promise<TranslationResponse[]> {
    if (!texts || texts.length === 0) {
      return [];
    }

    if (!targetLanguage) {
      throw new Error('Target language is required');
    }

    // Filter out empty texts
    const validTexts = texts.filter((text) => text && text.trim());

    if (validTexts.length === 0) {
      return [];
    }

    const results: TranslationResponse[] = [];

    // Process in batches to respect rate limits
    for (let i = 0; i < validTexts.length; i += batchSize) {
      const batch = validTexts.slice(i, i + batchSize);

      try {
        // Create promises for current batch
        const translationPromises = batch.map((text) =>
          this.translateText(text, targetLanguage).toPromise(),
        );

        // Execute current batch
        const batchResults = await Promise.all(translationPromises);
        results.push(
          ...(batchResults.filter((result) => result !== undefined) as TranslationResponse[]),
        );

        // Small delay between batches to avoid rate limiting
        if (i + batchSize < validTexts.length) {
          await this.delay(100);
        }
      } catch (error: any) {
        // Handle rate limiting gracefully
        if (error.status === 429) {
          const retryAfter = error.error?.retryAfter || 30;
          console.warn(`Rate limit hit, waiting ${retryAfter}s before retry...`);
          await this.delay(retryAfter * 1000);
          // Retry current batch
          i -= batchSize;
          continue;
        }
        throw this.createEnhancedError(error, 'Batch translation failed');
      }
    }

    return results;
  }

  /**
   * Enhanced error handling for production API responses
   * @param error - HTTP error response
   * @returns Enhanced error with user-friendly messages
   */
  private createEnhancedError(error: any, context: string = 'Translation failed'): Error {
    if (error.error && typeof error.error === 'object') {
      const prodError = error.error as ProductionErrorResponse;

      let message = prodError.message || prodError.error || context;

      // Add specific handling for different error types
      switch (error.status) {
        case 400:
          message = `Invalid request: ${prodError.message}`;
          break;
        case 408:
          message = `Request timed out (${prodError.timeout}ms). Please try again with shorter text.`;
          break;
        case 413:
          message = `Request too large (max: ${prodError.maxSize} bytes). Please reduce the content size.`;
          break;
        case 429:
          message = `Rate limit exceeded. Please wait ${prodError.retryAfter || 15} seconds and try again.`;
          break;
        case 503:
          message = `Translation service temporarily unavailable. Please try again in a few minutes.`;
          break;
        case 500:
          message = `Server error (${prodError.requestId || 'unknown'}). Please try again later.`;
          break;
        default:
          message = prodError.message || `${context}: ${error.status}`;
      }

      const enhancedError = new Error(message);
      (enhancedError as any).status = error.status;
      (enhancedError as any).originalError = prodError;
      return enhancedError;
    }

    // Fallback for non-production API errors
    return new Error(`${context}: ${error.message || 'Unknown error'}`);
  }

  /**
   * Utility method for delays (used in batch processing)
   */
  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Get comprehensive list of supported language codes
   * Enhanced list for production deployment
   * @returns Array of language objects with codes and names
   */
  getSupportedLanguages(): { code: string; name: string }[] {
    // Generated from bing-translate-api's own lang.json (the source of truth for which
    // codes translate() actually accepts), excluding the 'auto-detect' pseudo-entry.
    return [
      { code: 'ace', name: 'Acehnese (Latin)' },
      { code: 'af', name: 'Afrikaans' },
      { code: 'sq', name: 'Albanian' },
      { code: 'am', name: 'Amharic' },
      { code: 'ar', name: 'Arabic' },
      { code: 'arz', name: 'Arabic (Egyptian)' },
      { code: 'ary', name: 'Arabic (Moroccan)' },
      { code: 'arb', name: 'Arabic (Romanized)' },
      { code: 'hy', name: 'Armenian' },
      { code: 'as', name: 'Assamese' },
      { code: 'ast', name: 'Asturian' },
      { code: 'az', name: 'Azerbaijani' },
      { code: 'ban', name: 'Balinese' },
      { code: 'bn', name: 'Bangla' },
      { code: 'ba', name: 'Bashkir' },
      { code: 'eu', name: 'Basque' },
      { code: 'bbc', name: 'Batak Toba' },
      { code: 'be', name: 'Belarusian' },
      { code: 'bho', name: 'Bhojpuri' },
      { code: 'bik', name: 'Bikol' },
      { code: 'brx', name: 'Bodo' },
      { code: 'bs', name: 'Bosnian' },
      { code: 'bg', name: 'Bulgarian' },
      { code: 'yue', name: 'Cantonese (Traditional)' },
      { code: 'ca', name: 'Catalan' },
      { code: 'ceb', name: 'Cebuano' },
      { code: 'hne', name: 'Chhattisgarhi' },
      { code: 'lzh', name: 'Chinese (Literary)' },
      { code: 'zh-Hans', name: 'Chinese Simplified' },
      { code: 'zh-Hant', name: 'Chinese Traditional' },
      { code: 'co', name: 'Corsican' },
      { code: 'hr', name: 'Croatian' },
      { code: 'cs', name: 'Czech' },
      { code: 'da', name: 'Danish' },
      { code: 'prs', name: 'Dari' },
      { code: 'dv', name: 'Divehi' },
      { code: 'doi', name: 'Dogri' },
      { code: 'nl', name: 'Dutch' },
      { code: 'en', name: 'English' },
      { code: 'en-GB', name: 'English (United Kingdom)' },
      { code: 'epo', name: 'Esperanto' },
      { code: 'et', name: 'Estonian' },
      { code: 'fo', name: 'Faroese' },
      { code: 'fj', name: 'Fijian' },
      { code: 'fil', name: 'Filipino' },
      { code: 'fi', name: 'Finnish' },
      { code: 'fr', name: 'French' },
      { code: 'fr-CA', name: 'French (Canada)' },
      { code: 'fy', name: 'Frisian' },
      { code: 'fur', name: 'Friulian' },
      { code: 'gl', name: 'Galician' },
      { code: 'lug', name: 'Ganda' },
      { code: 'ka', name: 'Georgian' },
      { code: 'de', name: 'German' },
      { code: 'el', name: 'Greek' },
      { code: 'gu', name: 'Gujarati' },
      { code: 'ht', name: 'Haitian Creole' },
      { code: 'ha', name: 'Hausa' },
      { code: 'he', name: 'Hebrew' },
      { code: 'hil', name: 'Hiligaynon' },
      { code: 'hi', name: 'Hindi' },
      { code: 'mww', name: 'Hmong Daw' },
      { code: 'hu', name: 'Hungarian' },
      { code: 'iba', name: 'Iban' },
      { code: 'is', name: 'Icelandic' },
      { code: 'ig', name: 'Igbo' },
      { code: 'ilo', name: 'Ilocano' },
      { code: 'id', name: 'Indonesian' },
      { code: 'ikt', name: 'Inuinnaqtun' },
      { code: 'iu', name: 'Inuktitut' },
      { code: 'iu-Latn', name: 'Inuktitut (Latin)' },
      { code: 'ga', name: 'Irish' },
      { code: 'it', name: 'Italian' },
      { code: 'jam', name: 'Jamaican Patois' },
      { code: 'ja', name: 'Japanese' },
      { code: 'jav', name: 'Javanese' },
      { code: 'kea', name: 'Kabuverdianu' },
      { code: 'kn', name: 'Kannada' },
      { code: 'pam', name: 'Kapampangan' },
      { code: 'ks', name: 'Kashmiri' },
      { code: 'kk', name: 'Kazakh' },
      { code: 'km', name: 'Khmer' },
      { code: 'rw', name: 'Kinyarwanda' },
      { code: 'tlh-Latn', name: 'Klingon (Latin)' },
      { code: 'gom', name: 'Konkani' },
      { code: 'ko', name: 'Korean' },
      { code: 'kri', name: 'Krio' },
      { code: 'ku', name: 'Kurdish (Central)' },
      { code: 'kmr', name: 'Kurdish (Northern)' },
      { code: 'ky', name: 'Kyrgyz' },
      { code: 'lo', name: 'Lao' },
      { code: 'la', name: 'Latin' },
      { code: 'lv', name: 'Latvian' },
      { code: 'lij', name: 'Ligurian (Genoese)' },
      { code: 'lim', name: 'Limburgish' },
      { code: 'ln', name: 'Lingala' },
      { code: 'lt', name: 'Lithuanian' },
      { code: 'lmo', name: 'Lombard' },
      { code: 'dsb', name: 'Lower Sorbian' },
      { code: 'lb', name: 'Luxembourgish' },
      { code: 'mk', name: 'Macedonian' },
      { code: 'mai', name: 'Maithili' },
      { code: 'mg', name: 'Malagasy' },
      { code: 'ms', name: 'Malay' },
      { code: 'ml', name: 'Malayalam' },
      { code: 'mt', name: 'Maltese' },
      { code: 'mr', name: 'Marathi' },
      { code: 'mwr', name: 'Marwari' },
      { code: 'mfe', name: 'Mauritian Creole' },
      { code: 'min', name: 'Minangkabau (Latin)' },
      { code: 'mn-Cyrl', name: 'Mongolian (Cyrillic)' },
      { code: 'mn-Mong', name: 'Mongolian (Traditional)' },
      { code: 'my', name: 'Myanmar (Burmese)' },
      { code: 'mi', name: 'Māori' },
      { code: 'ne', name: 'Nepali' },
      { code: 'nb', name: 'Norwegian' },
      { code: 'nno', name: 'Norwegian Nynorsk' },
      { code: 'nya', name: 'Nyanja' },
      { code: 'oc', name: 'Occitan' },
      { code: 'or', name: 'Odia' },
      { code: 'pap', name: 'Papiamento' },
      { code: 'ps', name: 'Pashto' },
      { code: 'fa', name: 'Persian' },
      { code: 'pl', name: 'Polish' },
      { code: 'pt', name: 'Portuguese (Brazil)' },
      { code: 'pt-PT', name: 'Portuguese (Portugal)' },
      { code: 'pa', name: 'Punjabi' },
      { code: 'pnb', name: 'Punjabi (Shahmukhi)' },
      { code: 'otq', name: 'Querétaro Otomi' },
      { code: 'ro', name: 'Romanian' },
      { code: 'run', name: 'Rundi' },
      { code: 'ru', name: 'Russian' },
      { code: 'sm', name: 'Samoan' },
      { code: 'sa', name: 'Sanskrit' },
      { code: 'srd', name: 'Sardinian' },
      { code: 'sr-Cyrl', name: 'Serbian (Cyrillic)' },
      { code: 'sr-Latn', name: 'Serbian (Latin)' },
      { code: 'st', name: 'Sesotho' },
      { code: 'nso', name: 'Sesotho sa Leboa' },
      { code: 'tn', name: 'Setswana' },
      { code: 'crs', name: 'Seychelles French Creole' },
      { code: 'sn', name: 'Shona' },
      { code: 'scn', name: 'Sicilian' },
      { code: 'sd', name: 'Sindhi' },
      { code: 'si', name: 'Sinhala' },
      { code: 'sk', name: 'Slovak' },
      { code: 'sl', name: 'Slovenian' },
      { code: 'so', name: 'Somali' },
      { code: 'es', name: 'Spanish' },
      { code: 'su', name: 'Sundanese' },
      { code: 'sw', name: 'Swahili' },
      { code: 'sv', name: 'Swedish' },
      { code: 'ty', name: 'Tahitian' },
      { code: 'tgk', name: 'Tajik' },
      { code: 'ta', name: 'Tamil' },
      { code: 'tt', name: 'Tatar' },
      { code: 'te', name: 'Telugu' },
      { code: 'tet', name: 'Tetum' },
      { code: 'th', name: 'Thai' },
      { code: 'bo', name: 'Tibetan' },
      { code: 'ti', name: 'Tigrinya' },
      { code: 'tpi', name: 'Tok Pisin' },
      { code: 'to', name: 'Tongan' },
      { code: 'tr', name: 'Turkish' },
      { code: 'tk', name: 'Turkmen' },
      { code: 'uk', name: 'Ukrainian' },
      { code: 'hsb', name: 'Upper Sorbian' },
      { code: 'ur', name: 'Urdu' },
      { code: 'ug', name: 'Uyghur' },
      { code: 'uz', name: 'Uzbek (Latin)' },
      { code: 'vec', name: 'Venetian' },
      { code: 'vi', name: 'Vietnamese' },
      { code: 'war', name: 'Waray' },
      { code: 'cy', name: 'Welsh' },
      { code: 'xh', name: 'Xhosa' },
      { code: 'ydd', name: 'Yiddish (Eastern)' },
      { code: 'yo', name: 'Yoruba' },
      { code: 'yua', name: 'Yucatec Maya' },
      { code: 'zu', name: 'Zulu' },
    ];
  }

  /**
   * Enhanced HTTP error handler for production API
   * Provides user-friendly error messages and handles rate limiting
   * @param error - HTTP error response
   * @returns Observable error with enhanced messaging
   */
  private handleError(error: any): Observable<never> {
    let errorMessage = 'An unknown error occurred';
    let userFriendlyMessage = 'Translation service is temporarily unavailable';

    if (error.error instanceof ErrorEvent) {
      // Client-side network error
      errorMessage = `Network error: ${error.error.message}`;
      userFriendlyMessage = 'Network connection error. Please check your internet connection.';
    } else if (error.error && typeof error.error === 'object') {
      // Server-side error response from production API
      const prodError = error.error as ProductionErrorResponse;

      switch (error.status) {
        case 400:
          userFriendlyMessage =
            prodError.message || 'Invalid translation request. Please check your input.';
          break;
        case 408:
          userFriendlyMessage =
            'Translation request timed out. Please try again with shorter text.';
          break;
        case 413:
          userFriendlyMessage = 'Content too large. Please reduce the text size and try again.';
          break;
        case 429:
          const retrySeconds = prodError.retryAfter || 30;
          userFriendlyMessage = `Too many requests. Please wait ${retrySeconds} seconds and try again.`;
          break;
        case 503:
          userFriendlyMessage =
            'Translation service is temporarily down. Please try again in a few minutes.';
          break;
        case 500:
          userFriendlyMessage = `Server error${prodError.requestId ? ` (${prodError.requestId})` : ''}. Please try again later.`;
          break;
        default:
          userFriendlyMessage =
            prodError.message || prodError.error || 'Translation request failed';
      }

      errorMessage = prodError.message || prodError.error || `HTTP ${error.status}`;
    } else {
      // Legacy or generic error handling
      if (error.error && error.error.error) {
        errorMessage = error.error.error;
        userFriendlyMessage = error.error.error;
      } else if (error.message) {
        errorMessage = error.message;
        userFriendlyMessage = error.message;
      } else {
        errorMessage = `HTTP ${error.status}: ${error.statusText}`;
        userFriendlyMessage = `Service error (${error.status}). Please try again.`;
      }
    }

    // Log detailed error for debugging
    console.error('Translation Service Error:', {
      status: error.status,
      message: errorMessage,
      userMessage: userFriendlyMessage,
      error: error.error,
      timestamp: new Date().toISOString(),
    });

    // Return user-friendly error
    const enhancedError = new Error(userFriendlyMessage);
    (enhancedError as any).status = error.status;
    (enhancedError as any).originalError = error.error;

    return throwError(() => enhancedError);
  }
}
