import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Тесты сценариев опираются на полный каталог; скрытие моделей проверяет test/hidden-models.test.ts.
import { HIDDEN_KEYS } from "../src/catalog/hidden";
HIDDEN_KEYS.clear();
