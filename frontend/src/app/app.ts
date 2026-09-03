import { Component, signal, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CommonModule } from '@angular/common';
import { RouterOutlet } from '@angular/router';
import { TranslationService } from './translation.service';
import { JsonTreeComponent } from './json-tools/json-tree.component';
import { JsonDiffViewComponent } from './json-tools/json-diff-view.component';
import { computeJsonDiff, summarizeDiff, DiffNode } from './json-tools/json-diff.util';

type JsonViewMode = 'text' | 'tree';
type ResultViewMode = 'text' | 'tree' | 'diff';
type AppMode = 'translate' | 'compare';
type CompareSide = 'left' | 'right';

@Component({
  selector: 'app-root',
  imports: [CommonModule, FormsModule, RouterOutlet, JsonTreeComponent, JsonDiffViewComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private translationService = inject(TranslationService);

  // Top-level app mode: the translate workflow, or the standalone JSON compare tool
  appMode = signal<AppMode>('translate');

  // View-mode toggles for the translate workflow's input/output JSON panels
  inputViewMode = signal<JsonViewMode>('text');
  outputViewMode = signal<ResultViewMode>('text');

  // Standalone JSON compare tool state
  compareLeftText = signal('');
  compareRightText = signal('');
  compareLeftViewMode = signal<JsonViewMode>('text');
  compareRightViewMode = signal<JsonViewMode>('text');
  compareError = signal('');

  title = signal('🌍 Web-Form Translation Studio');

  // Form data
  inputText = signal('');
  selectedLanguage = signal('es');

  // Language dropdown state
  isLanguageDropdownOpen = signal(false);
  languageSearchQuery = signal('');

  // Results
  translatedResult = signal<string>('');
  isLoading = signal(false);
  errorMessage = signal<string>('');
  searchQuery = signal<string>('');
  copySuccess = signal<boolean>(false);

  // Available languages from service
  languages = this.translationService.getSupportedLanguages();

  // Get filtered languages based on search
  get filteredLanguages() {
    const query = this.languageSearchQuery().toLowerCase();
    if (!query) return this.languages;
    return this.languages.filter(
      (lang) => lang.name.toLowerCase().includes(query) || lang.code.toLowerCase().includes(query),
    );
  }

  // Get selected language display name
  get selectedLanguageName() {
    const selected = this.languages.find((lang) => lang.code === this.selectedLanguage());
    return selected ? selected.name : 'Select Language';
  }

  // === JSON tools: format / minify / tree view / diff ===================

  private safeParseJson(text: string): unknown {
    const trimmed = text.trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  get parsedInput(): unknown {
    return this.safeParseJson(this.inputText());
  }

  get parsedOutput(): unknown {
    return this.safeParseJson(this.translatedResult());
  }

  get inputOutputDiff(): DiffNode | null {
    const a = this.parsedInput;
    const b = this.parsedOutput;
    return a !== null && b !== null ? computeJsonDiff(a, b) : null;
  }

  get inputOutputDiffSummary() {
    const diff = this.inputOutputDiff;
    return diff ? summarizeDiff(diff) : null;
  }

  setInputViewMode(mode: JsonViewMode): void {
    this.inputViewMode.set(mode);
  }

  setOutputViewMode(mode: ResultViewMode): void {
    this.outputViewMode.set(mode);
  }

  /** Pretty-prints the input JSON in place. No-op with an error message if invalid. */
  formatInput(): void {
    const parsed = this.safeParseJson(this.inputText());
    if (parsed === null && this.inputText().trim()) {
      this.errorMessage.set('Cannot format: input is not valid JSON.');
      return;
    }
    if (parsed === null) return;
    this.inputText.set(JSON.stringify(parsed, null, 2));
    this.errorMessage.set('');
  }

  /** Compacts the input JSON to a single line in place. No-op with an error message if invalid. */
  minifyInput(): void {
    const parsed = this.safeParseJson(this.inputText());
    if (parsed === null && this.inputText().trim()) {
      this.errorMessage.set('Cannot minify: input is not valid JSON.');
      return;
    }
    if (parsed === null) return;
    this.inputText.set(JSON.stringify(parsed));
    this.errorMessage.set('');
  }

  // === Standalone "Compare JSON" tool =====================================

  setAppMode(mode: AppMode): void {
    this.appMode.set(mode);
    this.compareError.set('');
  }

  private compareTextSignal(side: CompareSide) {
    return side === 'left' ? this.compareLeftText : this.compareRightText;
  }

  get parsedCompareLeft(): unknown {
    return this.safeParseJson(this.compareLeftText());
  }

  get parsedCompareRight(): unknown {
    return this.safeParseJson(this.compareRightText());
  }

  get compareDiff(): DiffNode | null {
    const a = this.parsedCompareLeft;
    const b = this.parsedCompareRight;
    return a !== null && b !== null ? computeJsonDiff(a, b) : null;
  }

  get compareDiffSummary() {
    const diff = this.compareDiff;
    return diff ? summarizeDiff(diff) : null;
  }

  setCompareViewMode(side: CompareSide, mode: JsonViewMode): void {
    if (side === 'left') this.compareLeftViewMode.set(mode);
    else this.compareRightViewMode.set(mode);
  }

  formatCompare(side: CompareSide): void {
    const textSignal = this.compareTextSignal(side);
    const parsed = this.safeParseJson(textSignal());
    if (parsed === null && textSignal().trim()) {
      this.compareError.set(`Cannot format: ${side} panel is not valid JSON.`);
      return;
    }
    if (parsed === null) return;
    textSignal.set(JSON.stringify(parsed, null, 2));
    this.compareError.set('');
  }

  minifyCompare(side: CompareSide): void {
    const textSignal = this.compareTextSignal(side);
    const parsed = this.safeParseJson(textSignal());
    if (parsed === null && textSignal().trim()) {
      this.compareError.set(`Cannot minify: ${side} panel is not valid JSON.`);
      return;
    }
    if (parsed === null) return;
    textSignal.set(JSON.stringify(parsed));
    this.compareError.set('');
  }

  clearCompare(): void {
    this.compareLeftText.set('');
    this.compareRightText.set('');
    this.compareError.set('');
  }

  // Sample JSON for testing

  /**
   * Toggle language dropdown
   */
  toggleLanguageDropdown(): void {
    this.isLanguageDropdownOpen.set(!this.isLanguageDropdownOpen());
    if (this.isLanguageDropdownOpen()) {
      // Clear search when opening
      this.languageSearchQuery.set('');
      // Focus on search input after a short delay
      setTimeout(() => {
        const searchInput = document.querySelector('.language-search-input') as HTMLInputElement;
        if (searchInput) searchInput.focus();
      }, 100);
    }
  }

  /**
   * Select a language and close dropdown
   */
  selectLanguage(languageCode: string): void {
    this.selectedLanguage.set(languageCode);
    this.isLanguageDropdownOpen.set(false);
    this.languageSearchQuery.set('');
  }

  /**
   * Close dropdown when clicking outside
   */
  closeLanguageDropdown(): void {
    this.isLanguageDropdownOpen.set(false);
    this.languageSearchQuery.set('');
  }

  async onTranslate(): Promise<void> {
    const text = this.inputText().trim();
    const language = this.selectedLanguage();

    if (!text) {
      this.errorMessage.set('Please enter JSON to translate');
      return;
    }

    this.isLoading.set(true);
    this.errorMessage.set('');
    this.copySuccess.set(false);

    try {
      await this.translateJsonContent(text, language);
    } catch (error: any) {
      this.errorMessage.set(error.message || 'Translation failed');
      this.translatedResult.set('');
    } finally {
      this.isLoading.set(false);
    }
  }

  /**
   * Translate JSON object content
   */
  private async translateJsonContent(jsonText: string, language: string): Promise<void> {
    let jsonObject: any;
    try {
      jsonObject = JSON.parse(jsonText);
    } catch (parseError) {
      this.errorMessage.set('Invalid JSON format. Please check your input.');
      return;
    }

    // Chunked translation: flattens the object into small batches of strings
    // so large forms never risk a single request timing out.
    const result = await this.translationService.translateObjectChunked(jsonObject, language);
    this.translatedResult.set(JSON.stringify(result.translatedObject, null, 2));
    this.errorMessage.set('');
  }

  /**
   * Load sample JSON into input
   */

  /**
   * Load complex form object sample into input
   */

  /**
   * Test server's enhanced object translation
   */
  async testServerTranslation(): Promise<void> {
    this.isLoading.set(true);
    this.errorMessage.set('');

    try {
      const result = await this.translationService.testServerTranslation(this.selectedLanguage());

      if (result && result.translatedObject) {
        // Create sample object for display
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

        // Show both original and translated in the UI
        this.inputText.set(JSON.stringify(sampleObject, null, 2));
        this.translatedResult.set(JSON.stringify(result.translatedObject, null, 2));
      } else {
        this.errorMessage.set('Server test completed but no translation result received');
      }
    } catch (error: any) {
      this.errorMessage.set(error.message || 'Server test failed');
    } finally {
      this.isLoading.set(false);
    }
  }

  /**
   * Clear all fields
   */
  clearAll(): void {
    this.inputText.set('');
    this.translatedResult.set('');
    this.errorMessage.set('');
    this.searchQuery.set('');
    this.copySuccess.set(false);
  }

  /**
   * Copy translated JSON to clipboard
   */
  async copyResult(): Promise<void> {
    if (!this.translatedResult()) return;

    try {
      await navigator.clipboard.writeText(this.translatedResult());
      this.copySuccess.set(true);
      setTimeout(() => this.copySuccess.set(false), 2000);
    } catch (error) {
      // Fallback for older browsers
      const textArea = document.createElement('textarea');
      textArea.value = this.translatedResult();
      document.body.appendChild(textArea);
      textArea.select();
      document.execCommand('copy');
      document.body.removeChild(textArea);
      this.copySuccess.set(true);
      setTimeout(() => this.copySuccess.set(false), 2000);
    }
  }

  /**
   * Download the translated JSON as a file named {langCode}_{dateTime}.json
   */
  downloadResult(): void {
    if (!this.translatedResult()) return;

    const filename = `${this.selectedLanguage()}_${this.formatDateTimeForFilename(new Date())}.json`;

    const blob = new Blob([this.translatedResult()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  private formatDateTimeForFilename(date: Date): string {
    const pad = (n: number) => n.toString().padStart(2, '0');
    return (
      `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
      `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
    );
  }

  /**
   * Get filtered result based on search
   */
  get filteredResult(): string {
    const result = this.translatedResult();
    const query = this.searchQuery().toLowerCase();

    if (!query || !result) return result;

    // Simple highlighting - replace matching text with highlighted version
    return result.replace(
      new RegExp(`(${query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'),
      '<mark>$1</mark>',
    );
  }
}
