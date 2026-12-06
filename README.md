# Aurora Music

Нативный плеер YouTube Music для Windows в стиле Apple Music: Rust + Tauri v2, React + TypeScript + Tailwind CSS, Framer Motion, Mica/Acrylic, системные медиа-клавиши и трей.

![stack](https://img.shields.io/badge/Rust-Tauri%20v2-ff375f) ![stack](https://img.shields.io/badge/React-18-61dafb) ![stack](https://img.shields.io/badge/Tailwind-3.4-38bdf8)

## Возможности

- **Библиотека YouTube Music** — плейлисты, лайки и поиск через YouTube Data API v3 (OAuth 2.0, PKCE, loopback-redirect).
- **Воспроизведение без рекламы** — аудио извлекается локально через `yt-dlp`, кэшируется на диск и играет через asset-протокол Tauri. Плеер не зависит от встроенного YouTube-плеера.
- **Демо-режим** — 14 треков и 3 плейлиста доступны сразу, ещё до подключения аккаунта. Проверить интерфейс и звук можно за один клик.
- **Apple Music-подобный интерфейс** — тёмное стекло, волосяные границы `1px rgba(255,255,255,0.08)`, анимированный ambient-градиент из палитры обложки, hero-блок плейлиста, плавающий док плеера, очередь, эквалайзер активного трека.
- **Микроанимации** — `whileHover` / `whileTap` на кнопках, пружинные переходы, stagger-появление списков, масштаб обложки при воспроизведении.
- **Системная интеграция Windows** — Mica (с фолбэком на Acrylic), кастомный фреймлесс-титлбар, медиа-клавиши и оверлей SMTC через `souvlaki`, трей с быстрыми действиями.
- **Настройки в приложении** — OAuth Client ID / Secret, вход Google, cookies.txt для возрастных треков, размер и очистка кэша, статус `yt-dlp`.

## Скриншоты

> Соберите и запустите приложение — интерфейс открывается сразу в демо-режиме.

## Требования

| Компонент | Версия |
| --- | --- |
| Windows | 10 / 11 (x64) |
| WebView2 | предустановлен в Windows 11 |
| Rust (MSVC toolchain) | 1.77+ |
| Node.js | 18+ |
| Visual Studio Build Tools | Desktop development with C++ |
| [yt-dlp](https://github.com/yt-dlp/yt-dlp) | актуальная |

Установка `yt-dlp`:

```powershell
winget install yt-dlp.yt-dlp
```

Приложение ищет бинарник в таком порядке: `AURORA_YTDLP` → папка рядом с `.exe` → resources → `PATH` → `%LOCALAPPDATA%\Microsoft\WinGet\Links\yt-dlp.exe`.

## Запуск

```powershell
npm install
npm run tauri dev
```

Сборка установщика:

```powershell
npm run tauri build
```

Готовый установщик: `src-tauri/target/release/bundle/nsis/Aurora Music_0.1.0_x64-setup.exe`.

## Куда вводить OAuth-ключи

Ключи **не хранятся в коде и не нужны на этапе сборки**. Их можно ввести двумя способами.

### Способ 1 — окно настроек (рекомендуется)

1. Запустите Aurora Music.
2. Нажмите шестерёнку в левом нижнем углу (или `Ctrl + ,`).
3. Вставьте **OAuth Client ID** и **OAuth Client Secret**.
4. Нажмите **«Сохранить и войти»** — откроется браузер для входа в Google.
5. После согласия окно браузера покажет «Готово», а приложение подхватит токены автоматически.

### Способ 2 — файл конфигурации

Настройки сохраняются в:

```
%APPDATA%\com.aurora.music\config.json
```

```json
{
  "clientId": "1234567890-xxxxxxxx.apps.googleusercontent.com",
  "clientSecret": "GOCSPX-xxxxxxxxxxxxxxxx",
  "tokens": null,
  "cookiesPath": null,
  "channelTitle": null
}
```

> Client Secret хранится в открытом виде в профиле пользователя. Это desktop-приложение, поэтому секрет не является публичным, но не делитесь файлом конфигурации.

## Как получить Client ID и Client Secret

1. Откройте [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials).
2. Создайте проект (например, `Aurora Music`).
3. Включите [YouTube Data API v3](https://console.cloud.google.com/apis/library/youtube.googleapis.com).
4. Настройте **OAuth consent screen**:
   - тип **External**;
   - добавьте свой Google-аккаунт в **Test users**, пока приложение в статусе *Testing*;
   - scope `https://www.googleapis.com/auth/youtube.readonly` (приложение запрашивает только чтение).
5. **Create credentials → OAuth client ID → Desktop app**.
6. Скопируйте **Client ID** и **Client Secret** в настройки Aurora Music.

Приложение использует loopback-редирект `http://127.0.0.1:<случайный порт>` и PKCE, поэтому дополнительные Redirect URI в консоли указывать не нужно.

## Управление

| Действие | Клавиши |
| --- | --- |
| Пауза / воспроизведение | `Space` |
| Перемотка ±5 сек | `←` / `→` |
| Предыдущий / следующий трек | `Shift + ←` / `Shift + →` |
| Поиск | `Ctrl + K` |
| Настройки | `Ctrl + ,` |

Медиа-клавиши клавиатуры и оверлей Windows (SMTC) работают через `souvlaki`. Трей: показать окно, играть/пауза, следующий, предыдущий, выход. Кнопка закрытия окна сворачивает приложение в трей.

## Архитектура

```
src/                     React-приложение
  components/            TitleBar, Sidebar, Home, Search, CollectionView, PlayerDock, QueuePanel, SetupModal
  state/                 ToastContext, LibraryContext, PlayerContext (аудио-движок)
  lib/                   api.ts (invoke-обёртки), format.ts, colors.ts
src-tauri/src/
  lib.rs                 сборка Tauri, Mica/Acrylic, трей, SMTC, команды
  auth.rs                OAuth 2.0 + PKCE + loopback-сервер + refresh
  youtube.rs             YouTube Data API v3, парсинг длительности, demo-fallback
  ytdlp.rs               поиск бинарника, загрузка и кэш аудио
  media.rs               поток souvlaki (SMTC)
  tray.rs                системный трей
  commands.rs            Tauri-команды и палитра обложек
  state.rs               конфиг, токены, кэш
  demo.rs                демо-библиотека
```

### Поток воспроизведения

1. Фронтенд вызывает `resolve_track(videoId)`.
2. Rust проверяет кэш в `%APPDATA%\com.aurora.music\audio`.
3. Если файла нет — `yt-dlp` скачивает `bestaudio[ext=m4a]/bestaudio`.
4. Путь конвертируется через `convertFileSrc` и отдаётся в `<audio>`.
5. Следующий трек прогревается в фоне для бесшовных переходов.

### Палитра обложки

`get_palette` скачивает обложку, уменьшает до 48×48, кластеризует цвета с учётом насыщенности и возвращает 3 акцента. На фронтенде они анимируют ambient-фон и подсветку дока. При ошибке используется детерминированная fallback-палитра по ID трека.

## Ограничения

- YouTube Data API имеет дневную квоту (по умолчанию 10 000 единиц). Плейлисты и лайки кэшируются в состоянии сессии, но активный поиск расходует квоту.
- Для треков с возрастным ограничением может понадобиться `cookies.txt` (экспорт cookies YouTube из браузера). Путь задаётся в настройках.
- OAuth в статусе *Testing* работает только для добавленных Test users; токен обновления действует, пока Google не отзовёт доступ.
- Аудио кэшируется локально. Очистить кэш можно в настройках.

## Диагностика

| Симптом | Решение |
| --- | --- |
| «yt-dlp не найден» | `winget install yt-dlp.yt-dlp`, перезапустите приложение |
| «Google отклонил вход: access_denied» | Добавьте аккаунт в Test users на OAuth consent screen |
| «SESSION_EXPIRED» | Войдите заново в настройках |
| Трек не играет | Обновите `yt-dlp`, проверьте cookies для возрастных видео |
| Нет звука, но время идёт | Проверьте вывод Windows и громкость в доке |

## Лицензия

Учебный проект. YouTube и YouTube Music — товарные знаки Google LLC. Приложение не аффилировано с Google.
