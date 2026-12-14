// uploadManager.js
import { computeFileHash } from './utils.js';
import { checkFileExists, uploadFile } from './api.js';
import { clientLogger } from './logger.js';
import { escapeHtml } from './utils.js';

export class UploadManager {
    constructor(onUploadComplete) {
        this.uploadList = document.getElementById('uploadList');
        this.uploadManagerEl = document.getElementById('uploadManager');
        this.closeBtn = document.getElementById('closeManagerBtn');

        this.queue = [];
        this.isUploading = false;
        this.onUploadComplete = onUploadComplete;

        this.init();
    }

    init() {
        if (this.closeBtn) {
            this.closeBtn.addEventListener('click', () => this.clearAndHide());
        }

        // ДЕЛЕГИРОВАНИЕ СОБЫТИЙ ДЛЯ КРЕСТИКОВ
        if (this.uploadList) {
            this.uploadList.addEventListener('click', (e) => {
                // Ищем крестик (включая вложенные элементы)
                const cancelBtn = e.target.closest('.cancel-btn');

                if (!cancelBtn) return;

                // Находим родительский элемент загрузки
                const uploadItem = cancelBtn.closest('.upload-item');
                if (!uploadItem) return;

                const folderItems = this.queue.filter(
                    item => item.parentUi && item.parentUi.element === uploadItem
                );

                if (folderItems.length > 0) {
                    folderItems.forEach(item => {
                        item.cancelled = true;
                        if (item.xhr) item.xhr.abort();
                    });
                    folderItems[0].parentUi.setCancelled();
                    return;
                }

                const queueItem = this.queue.find(
                    item => item.uiItem && item.uiItem.element === uploadItem
                );

                if (!queueItem) {
                    return;
                }

                // Отмечаем как отмененный
                queueItem.cancelled = true;

                // Прерываем XHR если есть
                if (queueItem.xhr) {
                    queueItem.xhr.abort();
                }

                // Обновляем UI
                if (queueItem.uiItem) {
                    queueItem.uiItem.setCancelled();
                }

            });
        }
    }

    show() {
        if (this.uploadManagerEl) {
            this.uploadManagerEl.classList.remove('hidden');
        }
    }

    hide() {
        if (this.uploadManagerEl) {
            this.uploadManagerEl.classList.add('hidden');
        }
    }

    // ... existing code ...
    clearAndHide() {
        // Отменяем все активные загрузки
        this.queue.forEach(item => {
            if (item.xhr) item.xhr.abort();
        });

        if (this.uploadList) {
            this.uploadList.innerHTML = '';
        }
        this.queue = [];
        this.isUploading = false;
        this.hide();
    }

    addToQueue(filesArray) {
        if (!filesArray || filesArray.length === 0) return;

        // Проверяем, является ли это папкой (есть ли webkitRelativePath у первого файла)
        const firstFile = filesArray[0];
        if (firstFile.webkitRelativePath && filesArray.length > 1) {
            this.addFolderToQueue(filesArray);
            return;
        }

        // Стандартная логика для отдельных файлов
        const referenceNode = this.uploadList.firstChild;

        for (let i = filesArray.length - 1; i >= 0; i--) {
            const file = filesArray[i];
            const uiItem = this.createUploadItem(file, referenceNode);
            this.queue.unshift({ file, uiItem, xhr: null, cancelled: false });
        }

        this.show();

        if (!this.isUploading) {
            this.processQueue();
        }
    }
    addFolderToQueue(filesArray) {
        // 1. Находим корневую папку (наименьший общий префикс всех путей)
        const rootPath = this.findRootPath(filesArray);

        // 2. Группируем все файлы по их полному пути (включая вложенные папки)
        const allFilesMap = new Map();

        filesArray.forEach(file => {
            if (!file.webkitRelativePath) return;

            // Используем полный путь файла как ключ
            const filePath = file.webkitRelativePath;
            allFilesMap.set(filePath, file);
        });

        // 3. Создаем UI элемент только для корневой папки
        const totalFiles = allFilesMap.size;
        const rootName = rootPath.split('/').pop() || 'Root';

        const itemEl = document.createElement('div');
        itemEl.className = 'upload-item folder-upload-item';

        const safeRootPath = escapeHtml(rootPath);
        const safeRootName = escapeHtml(rootName);

        itemEl.innerHTML = `
            <div class="item-header">
                <span class="item-name" title="${safeRootPath}">📁 ${safeRootName} (${totalFiles} файлов)</span>
                <button class="cancel-btn" title="Отменить загрузку">×</button>
            </div>
            <div class="item-status">Подготовка...</div>
            <div class="progress-bg">
                <div class="progress-bar"></div>
            </div>
            <div class="folder-details" style="font-size: 0.8rem; color: var(--muted); margin-top: 5px;">
                Путь: ${safeRootPath}
            </div>
        `;

        this.uploadList.insertBefore(itemEl, this.uploadList.firstChild);

        const cancelBtn = itemEl.querySelector('.cancel-btn');
        const statusEl = itemEl.querySelector('.item-status');
        const barEl = itemEl.querySelector('.progress-bar');
        const detailsEl = itemEl.querySelector('.folder-details');

        const progressByFile = new Map();
        const completedFiles = new Set();
        const failedFiles = new Set();
        let aggregateProgress = 0;
        let isCancelled = false;

        const parentUi = {
            element: itemEl,
            updateProgress: (path, percent) => {
                if (isCancelled || completedFiles.has(path)) return;
                const previousProgress = progressByFile.get(path) || 0;
                const nextProgress = Math.max(previousProgress, Math.min(100, percent));
                progressByFile.set(path, nextProgress);
                aggregateProgress += nextProgress - previousProgress;

                statusEl.textContent = `Загружено ${completedFiles.size} из ${totalFiles} файлов`;
                barEl.style.width = (aggregateProgress / totalFiles) + '%';
            },
            completeFile: (path) => {
                if (isCancelled || completedFiles.has(path)) return;
                completedFiles.add(path);
                aggregateProgress += 100 - (progressByFile.get(path) || 0);
                progressByFile.set(path, 100);
                barEl.style.width = (aggregateProgress / totalFiles) + '%';

                if (completedFiles.size === totalFiles) {
                    if (failedFiles.size > 0) {
                        statusEl.textContent = `⚠️ Завершено с ошибками (${failedFiles.size})`;
                        itemEl.classList.add('error');
                        itemEl.classList.remove('success');
                    } else {
                        statusEl.textContent = `✅ Загружено ${totalFiles} файлов`;
                        itemEl.classList.add('success');
                        itemEl.classList.remove('error');
                    }
                    cancelBtn.style.display = 'none';
                }
            },
            setError: (message, path) => {
                if (!completedFiles.has(path)) {
                    statusEl.textContent = `Ошибка: ${message}`;
                }
                failedFiles.add(path);
                parentUi.completeFile(path);
            },
            setCancelled: () => {
                isCancelled = true;
                itemEl.classList.add('cancelled');
                statusEl.textContent = '⛔ Отменено';
                cancelBtn.style.display = 'none';
            }
        };

        // 4. Добавляем все файлы в очередь с ссылкой на родительский UI
        allFilesMap.forEach((file, filePath) => {
            progressByFile.set(filePath, 0);
            this.queue.push({
                file,
                filePath,
                isPartOfFolder: true,
                parentUi,
                cancelled: false
            });
        });

        this.show();

        if (!this.isUploading) {
            this.processQueue();
        }
    }

    // Новый метод для нахождения корневого пути
    findRootPath(filesArray) {
        if (!filesArray || filesArray.length === 0) return '';

        // Получаем первый путь
        const firstPath = filesArray[0].webkitRelativePath;
        if (!firstPath) return '';

        // Разбиваем на части
        const parts = firstPath.split('/');

        // Если есть только один файл, возвращаем его путь
        if (filesArray.length === 1) return firstPath;

        // Находим общий префикс для всех путей
        let commonPrefix = '';

        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            const prefix = parts.slice(0, i + 1).join('/');

            // Проверяем, есть ли этот префикс у всех других файлов
            let hasCommonPrefix = true;
            for (let j = 1; j < filesArray.length; j++) {
                const otherPath = filesArray[j].webkitRelativePath;
                if (!otherPath.startsWith(prefix)) {
                    hasCommonPrefix = false;
                    break;
                }
            }

            if (hasCommonPrefix) {
                commonPrefix = prefix;
            } else {
                break;
            }
        }

        return commonPrefix;
    }

    // ... existing code ...

    createUploadItem(file, referenceNode = null) {
        const itemEl = document.createElement('div');
        itemEl.className = 'upload-item';
        itemEl.setAttribute('data-testid', `upload-item-${file.name.replace(/\s+/g, '-')}`);

        const safeFilename = escapeHtml(file.name);

        itemEl.innerHTML = `
            <div class="item-header">
                <span class="item-name" title="${safeFilename}">${safeFilename}</span>
                <button class="cancel-btn" title="Отменить загрузку">×</button>
            </div>
            <div class="item-status">Ожидание...</div>
            <div class="progress-bg">
                <div class="progress-bar"></div>
            </div>
        `;

        if (referenceNode) {
            this.uploadList.insertBefore(itemEl, referenceNode);
        } else {
            this.uploadList.appendChild(itemEl);
        }

        const cancelBtn = itemEl.querySelector('.cancel-btn');
        cancelBtn.setAttribute('data-testid', `cancel-upload-btn-${file.name.replace(/\s+/g, '-')}`);

        return {
            element: itemEl,
            statusEl: itemEl.querySelector('.item-status'),
            barEl: itemEl.querySelector('.progress-bar'),
            setStatus: (text) => {
                const el = itemEl.querySelector('.item-status');
                if (el) el.textContent = text;
            },
            setProgress: (pct) => {
                const el = itemEl.querySelector('.progress-bar');
                if (el) el.style.width = pct + '%';
            },
            setSuccess: () => {
                itemEl.classList.add('success');
                itemEl.classList.remove('error', 'cancelled');
                const el = itemEl.querySelector('.item-status');
                if (el) el.textContent = '✅ Готово';
                cancelBtn.style.display = 'none';
            },
            setError: (msg) => {
                itemEl.classList.add('error');
                itemEl.classList.remove('success', 'cancelled');
                const el = itemEl.querySelector('.item-status');
                if (el) el.textContent = '❌ ' + msg;
                cancelBtn.style.display = 'none';
            },
            setCancelled: () => {
                itemEl.classList.add('cancelled');
                itemEl.classList.remove('success', 'error');
                const el = itemEl.querySelector('.item-status');
                if (el) el.textContent = '⛔ Отменено';
                cancelBtn.style.display = 'none';
            },
            remove: () => {
                itemEl.remove();
            }
        };
    }

    async processQueue() {
        if (this.queue.length === 0) {
            this.isUploading = false;
            return;
        }

        this.isUploading = true;

        const queueItem = this.queue[0];

        // Если элемент был удален или отменен
        if ((queueItem.uiItem && !document.body.contains(queueItem.uiItem.element)) || queueItem.cancelled) {
            this.queue.shift();
            this.processQueue();
            return;
        }

        try {
            await this.startUpload(queueItem);
        } catch (err) {
            if (err.message !== 'Cancelled' && err.name !== 'AbortError') {
                console.error("Ошибка при загрузке:", queueItem.file.name, err);
                if (queueItem.uiItem) queueItem.uiItem.setError('Ошибка');
                if (queueItem.parentUi) {
                    queueItem.parentUi.setError('Ошибка в файле: ' + queueItem.file.name, queueItem.filePath);
                }
            }
        } finally {
            this.queue.shift();

            // Увеличиваем паузу до 300мс, чтобы браузер успевал освобождать ресурсы
            setTimeout(() => {
                this.processQueue();
            }, 1000);
        }
    }

    async startUpload(queueItem) {
        return new Promise((resolve, reject) => {
            const file = queueItem.file;
            const uiItem = queueItem.uiItem;

            if (queueItem.parentUi && queueItem.parentUi.element.classList.contains('cancelled')) {
                reject(new Error('Cancelled'));
                return;
            }

            (async () => {
                let retries = 3;
                let hash = null;
                let skipFile = false;

                // 1. СРАЗУ меняем статус, чтобы пользователь видел реакцию
                if (uiItem) {
                    uiItem.setStatus('Загрузка...');
                    uiItem.setProgress(0); // Начинаем с нуля
                }

                while (retries > 0 && !hash && !skipFile) {
                    try {
                        if (queueItem.cancelled) {
                            reject(new Error('Cancelled'));
                            return;
                        }

                        // 2. Передаем колбэк для обновления прогресса во время хеширования (0% -> 40%)
                        hash = await computeFileHash(file, (percent) => {
                            if (uiItem) uiItem.setProgress(percent);
                            if (queueItem.parentUi) {
                                queueItem.parentUi.updateProgress(queueItem.filePath, percent);
                            }
                        });
                    } catch (e) {
                        if (e.message === 'FileNotReadable') {
                            console.warn(`[UPLOAD] Skipping unreadable file: ${file.name}`);
                            skipFile = true;
                            break;
                        }

                        retries--;
                        console.warn(`[HASH] Retry attempt for ${file.name}. Left: ${retries}`);
                        if (retries === 0) {
                            console.error(`[HASH] Failed to compute hash for ${file.name} after 3 attempts`, e);
                            throw e;
                        }
                        await new Promise(r => setTimeout(r, 500));
                    }
                }

                if (skipFile) {
                    if (queueItem.parentUi) {
                        queueItem.parentUi.setError('Файл недоступен', queueItem.filePath);
                    } else if (uiItem) {
                        uiItem.setStatus('⚠️ Пропущен');
                        uiItem.setSuccess();
                    }
                    resolve();
                    return;
                }

                if (queueItem.cancelled) {
                    reject(new Error('Cancelled'));
                    return;
                }

                if (uiItem) uiItem.setStatus('Проверка на сервере...');

                // ... (здесь остается ваш код проверки checkFileExists) ...
                let folderPath = '';
                if (file.webkitRelativePath) {
                    const parts = file.webkitRelativePath.split('/');
                    if (parts.length > 1) folderPath = parts.slice(0, -1).join('/');
                }
                const checkData = await checkFileExists(hash, folderPath);

                if (checkData.exists && checkData.owned) {
                    if (uiItem) uiItem.setStatus('Файл уже загружен');
                    if (uiItem) uiItem.setProgress(100); // Сразу 100%
                    if (queueItem.parentUi) queueItem.parentUi.completeFile(queueItem.filePath);
                    resolve();
                    return;
                }

                if (uiItem) uiItem.setStatus('Отправка данных...');

                // 3. Сетевая загрузка теперь заполняет оставшиеся 60% (от 40% до 100%)
                uploadFile(file, hash,
                    (networkPct) => { // networkPct приходит от 0 до 100
                        // Формула: 40% (хеширование завершено) + (60% * процент сети)
                        const totalProgress = 40 + (networkPct * 0.6);

                        if (queueItem.parentUi) {
                            queueItem.parentUi.updateProgress(queueItem.filePath, totalProgress);
                        }
                        if (uiItem) {
                            uiItem.setProgress(totalProgress);
                        }
                    },
                    (res) => {
                        // ... (ваш существующий код обработки успеха/ошибки) ...
                        if (res && res.success) {
                            if (uiItem) {
                                uiItem.setProgress(100);
                                uiItem.setStatus('Готово');
                                uiItem.setSuccess();
                            }
                            if (this.onUploadComplete && res.file_data) {
                                this.onUploadComplete(res.file_data);
                            }
                            if (queueItem.parentUi) {
                                queueItem.parentUi.completeFile(queueItem.filePath);
                            }
                            resolve();
                        } else {
                            // ... (ваш существующий код обработки ошибок, включая 429) ...
                            if (uiItem) uiItem.setError(res?.error || 'Ошибка сервера');
                            reject(new Error(res?.error));
                        }
                    },
                    (err) => {
                        if (uiItem) uiItem.setError(err.message);
                        reject(err);
                    },
                    (xhr) => {
                        queueItem.xhr = xhr;
                    },
                    folderPath
                );
            })().catch(err => {
                if (err.message === 'Cancelled' || err.name === 'AbortError') {
                    reject(new Error('Cancelled'));
                } else {
                    console.error('[UPLOAD] CRITICAL Exception in startUpload:', err);
                    if (uiItem) uiItem.setError('Ошибка обработки');
                    if (queueItem.parentUi) {
                        queueItem.parentUi.setError('Ошибка обработки', queueItem.filePath);
                    }
                    reject(err);
                }
            });
        });
    }
}
