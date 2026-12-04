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

## Спотовый монитор BTC и SOL на H4

Служба `treding-spot-h4.service` использует отдельный каталог `treding-spot-h4`. Укажите расположение актуального checkout в `WorkingDirectory`. Для переноса действующей сессии сначала остановите прежний процесс, затем скопируйте `state.json` и, если входы на паузе, `state.json.pause-entries` в новый каталог. Команда `--status` позволяет проверить перенесённое состояние перед запуском. Для новой сессии systemd создаст каталог автоматически.

```sh
install -d ~/.config/systemd/user
install -m 644 deploy/systemd/treding-spot-h4.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now treding-spot-h4.service
journalctl --user -u treding-spot-h4.service -n 30
node scripts/paper-spot-h4.mjs "${XDG_STATE_HOME:-$HOME/.local/state}/treding-spot-h4/state.json" --status
```

При остановке служба прерывает запросы и завершает процесс штатно. После аварийного завершения systemd запустит монитор повторно. Команды паузы и возобновления работают с тем же файлом состояния.

### Ежедневный архив H4

После запуска сессии установите дополнительные файлы в пользовательский каталог systemd. Укажите тот же `WorkingDirectory`, что у монитора.

```sh
install -m 644 deploy/systemd/treding-spot-h4-archive.service deploy/systemd/treding-spot-h4-archive.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now treding-spot-h4-archive.timer
systemctl --user start treding-spot-h4-archive.service
journalctl --user -u treding-spot-h4-archive.service -n 10
```

Таймер запускается в 00:10 по Баку. Если менеджер systemd был выключен, пропущенный запуск выполняется при его возвращении. Архивы сохраняются в `treding-spot-h4/archives` внутри каталога состояния systemd. Каждая новая копия получает отдельное имя и проверяется после записи. Старые копии остаются в каталоге.
