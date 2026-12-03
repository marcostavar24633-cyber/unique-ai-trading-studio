# Paper Trading под системным менеджером Linux

Примеры рассчитаны на пользовательский systemd, Node.js 24 и util-linux `flock`. Хост и каталог состояния должны быть доступны на весь срок наблюдения. Проверьте, что пользовательский менеджер запущен и сохраняется после выхода из SSH. Для запуска после выхода может понадобиться linger, если это разрешено администратором хоста.

1. Поместите проверенный checkout в `~/unique-ai-trading-studio` или измените `WorkingDirectory` в обоих файлах. Зафиксируйте SHA checkout и удерживайте эту версию на месте в течение прогона. Проверьте, что менеджер видит нужный `node`, и что публичные REST и WebSocket Bybit доступны с хоста. При необходимости укажите абсолютный путь к Node.js в `ExecStart`.
2. Оба сервиса используют `treding-paper` внутри пользовательского каталога состояния systemd, обычно `~/.local/state/treding-paper`. Перед переносом существующей сессии сохраните контрольную точку и остановите её прежний runner. Поместите проверенный файл `eth50.json` в каталог состояния. Перенос запускает новый отсчёт непрерывного наблюдения.
3. Установите файлы из корня репозитория и запустите runner:

   ```sh
   install -d ~/.config/systemd/user
   install -m 644 deploy/systemd/treding-paper*.service ~/.config/systemd/user/
   systemctl --user daemon-reload
   systemctl --user enable --now treding-paper.service
   ```

4. Запустите наблюдатель один раз для этого прогона. В переменной `TREDING_RUNNER_COMMIT` передайте полный SHA фактически запущенного checkout. Если он неизвестен, запустите команду `systemctl --user start` без присвоения переменной, предварительно убедившись, что в окружении менеджера нет старого значения.

   ```sh
   systemctl --user set-environment TREDING_RUNNER_COMMIT="$(git rev-parse HEAD)"
   systemctl --user start treding-paper-archive.service
   ```

5. Для проверки используйте `systemctl --user status treding-paper.service treding-paper-archive.service`, `journalctl --user -u treding-paper.service -u treding-paper-archive.service` и `node scripts/paper-status.mjs ~/.local/state/treding-paper/eth50.json`. Переподключитесь к хосту и проверьте, что процессы и контрольная точка сохранились. Runner перезапускается после завершения вне штатной остановки сервиса, а наблюдатель завершается после записи архива. Проверьте каталог комплекта командой `paper-status --verify-archive`.

`systemd-analyze --user verify deploy/systemd/treding-paper*.service` проверяет синтаксис примеров. Фактический жизненный цикл проверяется на целевом хосте.
