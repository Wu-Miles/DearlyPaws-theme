if (!customElements.get('pet-photo-upload')) {
  const ALLOWED_MIMES = new Set([
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'image/heic',
    'image/heif',
  ]);

  const ALLOWED_EXTS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']);

  class PetPhotoUpload extends HTMLElement {
    /**
     * @typedef {{
     *   id: number,
     *   name: string,
     *   previewUrl: string | null,
     *   remoteUrl: string | null,
     *   status: 'uploading' | 'success' | 'error',
     *   message: string,
     *   abortController: AbortController | null
     * }} PhotoItem
     */

    /** @type {PhotoItem[]} */
    #items = [];
    /** @type {number} */
    #nextId = 1;
    /** @type {number | null} */
    #replaceId = null;
    /** @type {HTMLButtonElement | null} */
    #disabledAtcBtn = null;
    /** @type {boolean} */
    #atcWasDisabled = false;
    /** @type {boolean} */
    #initialized = false;

    connectedCallback() {
      if (this.#initialized) return;
      this.#initialized = true;

      this.endpoint = (this.dataset.uploadEndpoint || '').trim();
      this.maxSizeMb = Number(this.dataset.maxSizeMb) || 15;
      this.maxPhotos = Math.max(1, Number(this.dataset.maxPhotos) || 3);
      this.productId = (this.dataset.productId || '').trim();

      this.hiddenInputs = Array.from(this.querySelectorAll('[data-pet-photo-input]'));
      this.statusInput = this.querySelector('[data-pet-photo-status-input]');
      this.headerEl = this.querySelector('[data-pet-photo-header]');
      this.countEl = this.querySelector('[data-pet-photo-count]');
      this.listEl = this.querySelector('[data-pet-photo-list]');
      this.triggerWrap = this.querySelector('[data-pet-photo-trigger-wrap]');
      this.openBtn = this.querySelector('[data-pet-photo-open]');
      this.triggerLabel = this.querySelector('[data-pet-photo-trigger-label]');
      this.triggerHint = this.querySelector('[data-pet-photo-trigger-hint]');
      this.limitNote = this.querySelector('[data-pet-photo-limit-note]');
      this.errorEl = this.querySelector('[data-pet-photo-error]');
      this.dialog = this.querySelector('[data-pet-photo-dialog]');
      this.dialogTitle = this.querySelector('[data-pet-photo-dialog-title]');
      this.dialogSubtitle = this.querySelector('[data-pet-photo-dialog-subtitle]');
      this.fileHint = this.querySelector('[data-pet-photo-file-hint]');
      this.closeBtn = this.querySelector('[data-pet-photo-close]');
      this.fileInput = this.querySelector('[data-pet-photo-file]');
      this.cameraInput = this.querySelector('[data-pet-photo-camera]');

      this.form = this.closest('form');
      this.horizonProductId =
        this.closest('product-form-component')?.dataset.productId || '';

      this.openBtn?.addEventListener('click', this.#handleOpenAdd);
      this.closeBtn?.addEventListener('click', this.#handleClose);
      this.dialog?.addEventListener('click', this.#handleDialogBackdropClick);
      this.dialog?.addEventListener('close', this.#handleDialogNativeClose);
      this.fileInput?.addEventListener('change', this.#handleFileChange);
      this.cameraInput?.addEventListener('change', this.#handleFileChange);
      this.form?.addEventListener('submit', this.#handleFormSubmit, true);
      this.form?.addEventListener('click', this.#handleFormAtcClick, true);
      if (this.productId || this.horizonProductId) {
        document.addEventListener('click', this.#handleDocumentAtcClick, true);
      }

      this.#syncHiddenInputs();
      this.#render();
    }

    disconnectedCallback() {
      for (const item of this.#items) {
        item.abortController?.abort();
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      }
      this.#items = [];
      this.#restoreAddToCart();
      this.form?.removeEventListener('submit', this.#handleFormSubmit, true);
      this.form?.removeEventListener('click', this.#handleFormAtcClick, true);
      if (this.productId || this.horizonProductId) {
        document.removeEventListener('click', this.#handleDocumentAtcClick, true);
      }
    }

    get #uploadingCount() {
      return this.#items.filter((item) => item.status === 'uploading').length;
    }

    get #isUploading() {
      return this.#uploadingCount > 0;
    }

    #handleOpenAdd = () => {
      this.#clearError();
      if (this.#items.length >= this.maxPhotos) {
        this.#showError(
          `You can upload up to ${this.maxPhotos} photos. Replace or remove one to upload another.`
        );
        return;
      }
      this.#replaceId = null;
      this.#openDialog(false);
    };

    /** @param {number} id */
    #handleOpenReplace(id) {
      this.#clearError();
      this.#replaceId = id;
      this.#openDialog(true);
    }

    /** @param {boolean} isReplace */
    #openDialog(isReplace) {
      if (!this.dialog) return;
      const remaining = Math.max(0, this.maxPhotos - this.#items.length);

      if (this.fileInput) {
        this.fileInput.multiple = !isReplace && remaining > 1;
      }
      if (this.dialogTitle) {
        this.dialogTitle.textContent = isReplace ? 'Replace this photo' : "Add your pet's photos";
      }
      if (this.dialogSubtitle) {
        this.dialogSubtitle.textContent = isReplace
          ? 'Choose a new clear, well-lit photo to replace this slot.'
          : `You can add up to ${remaining} more photo${remaining === 1 ? '' : 's'} (max ${this.maxPhotos} total).`;
      }
      if (this.fileHint) {
        this.fileHint.textContent = isReplace
          ? `JPG, PNG, WebP, or HEIC (max ${this.maxSizeMb} MB)`
          : `JPG, PNG, WebP, or HEIC (max ${this.maxSizeMb} MB each, up to ${this.maxPhotos} photos)`;
      }

      if (typeof this.dialog.showModal === 'function') {
        if (!this.dialog.open) this.dialog.showModal();
      } else {
        this.dialog.setAttribute('open', '');
      }
    }

    #handleClose = () => {
      if (!this.dialog) return;
      if (typeof this.dialog.close === 'function') {
        if (this.dialog.open) this.dialog.close();
      } else {
        this.dialog.removeAttribute('open');
        this.#replaceId = null;
      }
    };

    #handleDialogNativeClose = () => {
      this.#replaceId = null;
    };

    /** @param {MouseEvent} event */
    #handleDialogBackdropClick = (event) => {
      if (event.target === this.dialog) {
        this.#handleClose();
      }
    };

    /** @param {Event} event */
    #handleFileChange = (event) => {
      const input = /** @type {HTMLInputElement} */ (event.currentTarget);
      const files = Array.from(input.files || []);
      // 清空 value，确保重复选择同一张文件也能再次触发 change
      input.value = '';
      if (!files.length) return;

      const replaceId = this.#replaceId;
      this.#handleClose();
      this.#clearError();

      if (replaceId != null) {
        this.#replacePhoto(replaceId, files[0]);
        return;
      }

      this.#addFiles(files);
    };

    /** @param {File[]} files */
    #addFiles(files) {
      const remaining = this.maxPhotos - this.#items.length;
      if (remaining <= 0) {
        this.#showError(
          `You can upload up to ${this.maxPhotos} photos. Replace or remove one to upload another.`
        );
        return;
      }

      const messages = [];
      let accepted = files;
      if (files.length > remaining) {
        accepted = files.slice(0, remaining);
        messages.push(
          `Maximum ${this.maxPhotos} photos allowed — only the first ${remaining} selected photo${remaining === 1 ? '' : 's'} ${remaining === 1 ? 'was' : 'were'} added.`
        );
      }

      for (const file of accepted) {
        const validationError = this.#validateFile(file);
        if (validationError) {
          messages.push(`${file.name || 'Photo'}: ${validationError}`);
          continue;
        }
        if (!this.endpoint) {
          messages.push('Upload service is not configured.');
          break;
        }

        /** @type {PhotoItem} */
        const item = {
          id: this.#nextId++,
          name: file.name || `pet-photo-${this.#items.length + 1}.jpg`,
          previewUrl: URL.createObjectURL(file),
          remoteUrl: null,
          status: 'uploading',
          message: 'Uploading...',
          abortController: null,
        };
        this.#items.push(item);
        this.#uploadItem(item, file);
      }

      this.#syncHiddenInputs();
      this.#syncAtcGuard();
      this.#render();

      if (messages.length) {
        this.#showError(messages.join(' '));
      }
    }

    /**
     * @param {number} id
     * @param {File} file
     */
    #replacePhoto(id, file) {
      const item = this.#items.find((entry) => entry.id === id);
      if (!item) return;

      const validationError = this.#validateFile(file);
      if (validationError) {
        this.#showError(validationError);
        return;
      }
      if (!this.endpoint) {
        this.#showError('Upload service is not configured.');
        return;
      }

      item.abortController?.abort();
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);

      item.name = file.name || item.name;
      item.previewUrl = URL.createObjectURL(file);
      item.remoteUrl = null;
      item.status = 'uploading';
      item.message = 'Uploading...';
      item.abortController = null;

      this.#syncHiddenInputs();
      this.#syncAtcGuard();
      this.#render();
      this.#uploadItem(item, file);
    }

    /** @param {number} id */
    #removePhoto(id) {
      const idx = this.#items.findIndex((entry) => entry.id === id);
      if (idx === -1) return;

      const [removed] = this.#items.splice(idx, 1);
      removed.abortController?.abort();
      if (removed.previewUrl) URL.revokeObjectURL(removed.previewUrl);

      this.#clearError();
      this.#syncHiddenInputs();
      this.#syncAtcGuard();
      this.#render();

      this.dispatchEvent(
        new CustomEvent('pet-photo:removed', {
          bubbles: true,
          detail: { urls: this.#getUploadedUrls() },
        })
      );
    }

    /**
     * @param {PhotoItem} item
     * @param {File} file
     */
    async #uploadItem(item, file) {
      const controller = new AbortController();
      item.abortController = controller;

      try {
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch(this.endpoint, {
          method: 'POST',
          body: formData,
          signal: controller.signal,
        });

        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }

        if (!response.ok || !payload?.ok || !payload?.url) {
          throw new Error(payload?.error || `Upload failed (HTTP ${response.status}).`);
        }

        if (controller.signal.aborted || !this.#items.includes(item)) return;

        item.remoteUrl = payload.url;
        item.status = 'success';
        item.message = 'Uploaded';
        item.abortController = null;

        this.#syncHiddenInputs();
        this.#syncAtcGuard();
        this.#render();

        this.dispatchEvent(
          new CustomEvent('pet-photo:uploaded', {
            bubbles: true,
            detail: { url: payload.url, key: payload.key, urls: this.#getUploadedUrls() },
          })
        );
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!this.#items.includes(item)) return;

        const message =
          error instanceof Error ? error.message : 'Unable to upload photo. Please try again.';
        item.remoteUrl = null;
        item.status = 'error';
        item.message = 'Upload failed';
        item.abortController = null;

        this.#syncHiddenInputs();
        this.#syncAtcGuard();
        this.#render();
        this.#showError(`${item.name}: ${message}`);
      }
    }

    /** @param {SubmitEvent} event */
    #handleFormSubmit = (event) => {
      this.#guardCartAction(event);
    };

    /** @param {MouseEvent} event */
    #handleFormAtcClick = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const btn = target.closest('[ref="addToCartButton"], button[type="submit"][name="add"]');
      if (!btn) return;
      this.#guardCartAction(event);
    };

    /** @param {MouseEvent} event */
    #handleDocumentAtcClick = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const dmBtn = this.productId
        ? target.closest(
            `[data-button-action="add-to-cart"][data-dm-product-id="${this.productId}"]`
          )
        : null;
      const stickyBtn = this.horizonProductId
        ? target.closest(
            `sticky-add-to-cart[data-product-id="${this.horizonProductId}"] [ref="addToCartButton"]`
          )
        : null;

      if (!dmBtn && !stickyBtn) return;
      this.#guardCartAction(event);
    };

    /** @param {Event} event */
    #guardCartAction(event) {
      if (this.#isUploading) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        this.#setValidationError(true, 'Please wait for your photo to finish uploading...');
        this.#scrollToUploadBox();
        return false;
      }

      if (this.#getUploadedUrls().length === 0) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        this.#setValidationError(
          true,
          'Please upload at least 1 pet photo before adding to cart.'
        );
        this.#scrollToUploadBox();
        return false;
      }

      return true;
    }

    #scrollToUploadBox() {
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      this.scrollIntoView({
        behavior: reduceMotion ? 'auto' : 'smooth',
        block: 'center',
      });
      if (this.openBtn && !this.triggerWrap?.hidden) {
        this.openBtn.focus({ preventScroll: true });
      }
    }

    /** @param {File} file */
    #validateFile(file) {
      if (!file || file.size <= 0) {
        return 'File is empty. Please choose another photo.';
      }

      const mime = (file.type || '').toLowerCase().trim();
      const name = (file.name || '').toLowerCase();
      const extMatch = name.match(/\.([a-z0-9]+)$/);
      const ext = extMatch ? extMatch[1] : '';

      const isAllowedMime = ALLOWED_MIMES.has(mime);
      const isAllowedExt = ALLOWED_EXTS.has(ext);
      if (!isAllowedMime && !isAllowedExt) {
        return 'Unsupported format. Use JPG, PNG, WebP, or HEIC.';
      }

      const maxBytes = this.maxSizeMb * 1024 * 1024;
      if (file.size > maxBytes) {
        return `File exceeds ${this.maxSizeMb} MB limit.`;
      }

      return null;
    }

    #getUploadedUrls() {
      return this.#items
        .filter((item) => item.status === 'success' && item.remoteUrl)
        .map((item) => /** @type {string} */ (item.remoteUrl));
    }

    #syncHiddenInputs() {
      const urls = this.#getUploadedUrls();
      this.hiddenInputs.forEach((input, index) => {
        const url = urls[index] || '';
        input.value = url;
        input.disabled = !url;
      });
      if (this.statusInput) {
        this.statusInput.value =
          urls.length > 0 ? `Uploaded (${urls.length})` : 'Not uploaded';
      }
    }

    #syncAtcGuard() {
      if (this.#isUploading) {
        this.#disableAddToCart();
      } else {
        this.#restoreAddToCart();
      }
    }

    #disableAddToCart() {
      if (this.productId) {
        document
          .querySelectorAll(
            `[data-button-action="add-to-cart"][data-dm-product-id="${this.productId}"]`
          )
          .forEach((el) => {
            el.setAttribute('data-pet-photo-busy', 'true');
            el.setAttribute('aria-busy', 'true');
          });
      }
      if (!this.form || this.#disabledAtcBtn) return;
      const btn = /** @type {HTMLButtonElement | null} */ (
        this.form.querySelector('[ref="addToCartButton"], button[type="submit"][name="add"]')
      );
      if (!btn) return;
      this.#disabledAtcBtn = btn;
      this.#atcWasDisabled = btn.disabled;
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
    }

    #restoreAddToCart() {
      if (this.productId) {
        document
          .querySelectorAll(
            `[data-button-action="add-to-cart"][data-dm-product-id="${this.productId}"][data-pet-photo-busy="true"]`
          )
          .forEach((el) => {
            el.removeAttribute('data-pet-photo-busy');
            el.removeAttribute('aria-busy');
          });
      }
      const btn = this.#disabledAtcBtn;
      if (!btn) return;
      btn.disabled = this.#atcWasDisabled;
      btn.removeAttribute('aria-busy');
      this.#disabledAtcBtn = null;
      this.#atcWasDisabled = false;
    }

    #render() {
      const count = this.#items.length;
      const uploadedCount = this.#getUploadedUrls().length;

      if (this.#isUploading) {
        this.dataset.state = 'uploading';
      } else if (this.#items.some((item) => item.status === 'error')) {
        this.dataset.state = 'error';
      } else if (uploadedCount > 0) {
        this.dataset.state = 'success';
      } else {
        this.dataset.state = 'idle';
      }

      if (this.headerEl) this.headerEl.hidden = count === 0;
      if (this.countEl) this.countEl.textContent = `${count}/${this.maxPhotos}`;
      if (this.listEl) {
        this.listEl.hidden = count === 0;
        this.listEl.replaceChildren(
          ...this.#items.map((item, idx) => this.#buildCard(item, idx))
        );
      }

      const isFull = count >= this.maxPhotos;
      if (this.triggerWrap) this.triggerWrap.hidden = isFull;
      if (this.limitNote) this.limitNote.hidden = !isFull;

      if (this.triggerLabel) {
        this.triggerLabel.textContent =
          count === 0 ? 'Add photo' : `Add another photo (${count}/${this.maxPhotos})`;
      }
      if (this.triggerHint) {
        const remaining = Math.max(0, this.maxPhotos - count);
        this.triggerHint.textContent =
          count === 0
            ? `Required — upload 1 to ${this.maxPhotos} photos of your pet`
            : `You can add ${remaining} more photo${remaining === 1 ? '' : 's'}`;
      }
    }

    /**
     * @param {PhotoItem} item
     * @param {number} index
     */
    #buildCard(item, index) {
      const card = document.createElement('div');
      card.className = 'pet-photo-upload__preview';
      card.dataset.status = item.status;

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'pet-photo-upload__thumb-wrap';

      const img = document.createElement('img');
      img.className = 'pet-photo-upload__thumb';
      img.alt = `Pet photo ${index + 1} preview`;
      img.width = 64;
      img.height = 64;
      img.loading = 'lazy';
      if (item.previewUrl) img.src = item.previewUrl;
      thumbWrap.appendChild(img);

      if (item.status === 'uploading') {
        const overlay = document.createElement('div');
        overlay.className = 'pet-photo-upload__spinner-overlay';
        overlay.setAttribute('aria-hidden', 'true');
        const spinner = document.createElement('span');
        spinner.className = 'pet-photo-upload__spinner';
        overlay.appendChild(spinner);
        thumbWrap.appendChild(overlay);
      }

      const meta = document.createElement('div');
      meta.className = 'pet-photo-upload__meta';

      const nameEl = document.createElement('p');
      nameEl.className = 'pet-photo-upload__filename';
      nameEl.textContent = `Photo ${index + 1} · ${item.name}`;

      const statusEl = document.createElement('p');
      statusEl.className = 'pet-photo-upload__status';
      statusEl.setAttribute('role', 'status');
      statusEl.setAttribute('aria-live', 'polite');
      statusEl.textContent = item.message;

      const actions = document.createElement('div');
      actions.className = 'pet-photo-upload__actions';

      const replaceBtn = document.createElement('button');
      replaceBtn.type = 'button';
      replaceBtn.className = 'pet-photo-upload__action-btn';
      replaceBtn.textContent = 'Replace';
      replaceBtn.addEventListener('click', () => this.#handleOpenReplace(item.id));

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'pet-photo-upload__action-btn pet-photo-upload__action-btn--danger';
      removeBtn.textContent = 'Remove';
      removeBtn.addEventListener('click', () => this.#removePhoto(item.id));

      actions.append(replaceBtn, removeBtn);
      meta.append(nameEl, statusEl, actions);
      card.append(thumbWrap, meta);
      return card;
    }

    /** @param {string} message */
    #showError(message) {
      this.#setValidationError(true, message);
    }

    #clearError() {
      this.#setValidationError(false, '');
    }

    /**
     * @param {boolean} active
     * @param {string} message
     */
    #setValidationError(active, message) {
      if (active) {
        this.dataset.validationError = 'true';
        if (this.errorEl) {
          this.errorEl.textContent = message;
          this.errorEl.hidden = false;
        }
      } else {
        delete this.dataset.validationError;
        if (this.errorEl) {
          this.errorEl.textContent = '';
          this.errorEl.hidden = true;
        }
      }
    }
  }

  customElements.define('pet-photo-upload', PetPhotoUpload);
}
