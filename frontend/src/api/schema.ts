/**
 * Generated from the backend's OpenAPI document. Do not edit by hand.
 *
 * Regenerate with `npm run api:generate`; `npm run api:check` fails when this
 * file and the backend disagree.
 *
 * This is the transport layer — the shape the server actually sends. The
 * domain model the app is written against is `src/types.ts`, which is written
 * by hand and keeps the comments explaining why it is shaped as it is.
 */
export interface paths {
    "/search": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Search Current Work */
        get: operations["search_current_work_search_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/book-replace/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Book Replace Preview */
        post: operations["post_book_replace_preview_book_replace_preview_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/book-replace": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Book Replace */
        post: operations["post_book_replace_book_replace_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/book-replace/{replace_id}/undo": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Book Replace Undo */
        post: operations["post_book_replace_undo_book_replace__replace_id__undo_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/export/manuscript": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Current Manuscript */
        get: operations["export_current_manuscript_export_manuscript_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Current Package */
        get: operations["export_current_package_packages_export_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/export/parts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Export Current Package Parts */
        get: operations["export_current_package_parts_packages_export_parts_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/data-migration/export": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Prepare Data Export
         * @description 导出第一步：打包（这一阵拿着「同时只做一件」那把锁），回取文件用的编号。
         */
        post: operations["prepare_data_export_data_migration_export_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/data-migration/export/{token}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Download Data Export
         * @description 导出第二步：发那份做好的 zip。两分钟里同一个编号重复取都是这一份、发完不删（到点、下一次导出、程序退出时删）；不拿锁、不再打包。
         *     `no-store`：里面有服务商的 Key 和全部的书，别进浏览器的缓存。
         */
        get: operations["download_data_export_data_migration_export__token__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/data-migration/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Stage Data Import
         * @description 第一步：请求体是 zip 的原始字节（同 `/packages/import`），边收边写盘。解开、校验放进线程池，不卡住别的请求。
         */
        post: operations["stage_data_import_data_migration_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/data-migration/import/{token}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Commit Data Import */
        post: operations["commit_data_import_data_migration_import__token__post"];
        /** Cancel Data Import */
        delete: operations["cancel_data_import_data_migration_import__token__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Packages Route */
        get: operations["list_packages_route_packages_get"];
        put?: never;
        /** Create Package Route */
        post: operations["create_package_route_packages_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/sample": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Open Sample Package Route
         * @description 书架上「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）：作品文件夹里造一本《巡夜录》、回它的名字，前端接着 `POST /packages/select`。
         *     已经有同名的回那一本、不覆盖；作品文件夹不在同上一条回 409 `works_root_missing`。见 `backend/sample_book.py`。
         */
        post: operations["open_sample_package_route_packages_sample_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/backups": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Backups Route */
        get: operations["list_backups_route_packages_backups_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/backups/copy": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Backup Copy Route */
        get: operations["backup_copy_route_packages_backups_copy_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Restore Backup Route */
        post: operations["restore_backup_route_packages_restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/select": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Select Package Route */
        post: operations["select_package_route_packages_select_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/import": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Current Package */
        post: operations["import_current_package_packages_import_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/packages/import/model-settings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Add Imported Model Settings Route */
        post: operations["add_imported_model_settings_route_packages_import_model_settings_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/import/manuscript/preview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Preview Manuscript
         * @description 拆一份稿子给作者看，**照导进去以后的样子摆**（T2，`txt_import.place_in_book`，同导入那一份）：要看一眼书里现在有没有「未分卷」的章，
         *     所以和导入一样认开着的那本书（`package` 不给就是它）；一本书都没开时当空书摆。只读，不写。
         */
        post: operations["preview_manuscript_import_manuscript_preview_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/import/manuscript/extract": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Extract Manuscript
         * @description Word 文档（.docx / .doc / 金山 .wps）→ 纯文本。请求体是文件的原始字节（同 `/packages/import`）。
         *
         *     只读不写：拿回来的 `text` 接着走 `/import/manuscript/preview` 与 `/import/manuscript`，拆章一套（`word_import.py` 头上）。
         *     认不出、读不了的回 400，`detail` 是给作者看的那句话。解析是纯计算，放进线程池，不卡住别的请求。
         */
        post: operations["extract_manuscript_import_manuscript_extract_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/import/manuscript": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Import Manuscript Route */
        post: operations["import_manuscript_route_import_manuscript_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/works-root": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Works Root */
        get: operations["get_works_root_settings_works_root_get"];
        /** Put Works Root */
        put: operations["put_works_root_settings_works_root_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/backup-root": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Backup Root */
        get: operations["get_backup_root_settings_backup_root_get"];
        /** Put Backup Root */
        put: operations["put_backup_root_settings_backup_root_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/backups/run": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Run Backups Route
         * @description 「立即备份」：书架上的每一本都备一次（不看有没有写入、不看过没过一小时），回每一本成没成、没成的为什么。
         */
        post: operations["run_backups_route_backups_run_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/model": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Model Settings */
        get: operations["get_model_settings_settings_model_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/provider": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Provider Settings */
        put: operations["put_provider_settings_settings_provider_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/provider/profiles/{profile_id}/enabled": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Set Provider Enabled */
        put: operations["set_provider_enabled_settings_provider_profiles__profile_id__enabled_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/provider/profiles/{profile_id}/context-window": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Set Provider Context Window */
        put: operations["set_provider_context_window_settings_provider_profiles__profile_id__context_window_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/provider/profiles/{profile_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Provider Profile */
        delete: operations["delete_provider_profile_settings_provider_profiles__profile_id__delete"];
        options?: never;
        head?: never;
        /** Rename Provider Profile */
        patch: operations["rename_provider_profile_settings_provider_profiles__profile_id__patch"];
        trace?: never;
    };
    "/settings/provider/models": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Provider Models */
        post: operations["post_provider_models_settings_provider_models_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/agent": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Agent Settings */
        put: operations["put_agent_settings_settings_agent_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/organizer": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Organizer Settings */
        put: operations["put_organizer_settings_settings_organizer_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/writer": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Writer Settings */
        put: operations["put_writer_settings_settings_writer_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/mcp": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Mcp Connection
         * @description 连接钥匙（没有就现生成一把）、入口路径 `/mcp`、整条地址、设置所在的文件夹与弹框确认开关。
         */
        get: operations["get_mcp_connection_settings_mcp_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/mcp/key": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Mcp Key
         * @description 换一把新钥匙：旧的当场作废，已经连着的 AI 工具下一次调用就连不上，要照新钥匙重新配。
         */
        post: operations["post_mcp_key_settings_mcp_key_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/mcp/confirm": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Put Mcp Confirm
         * @description 切换「采纳和批准交接单前要求外部 AI 工具弹框确认」全局开关；实时生效，无需重启或重连 MCP。
         */
        put: operations["put_mcp_confirm_settings_mcp_confirm_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/personas": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Personas */
        get: operations["get_personas_settings_personas_get"];
        put?: never;
        /** Post Persona */
        post: operations["post_persona_settings_personas_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/personas/enabled": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Put Personas Enabled
         * @description 开关：关掉不删人设、不清选用的那一个。关着时协作那一轮和没有这个功能时完全一样。
         */
        put: operations["put_personas_enabled_settings_personas_enabled_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/personas/active": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Put Personas Active
         * @description 选用哪一个（同一时间只用一个；`null` = 不用）。正在回答的那一轮照开跑时那一个，下一轮起用新的。
         */
        put: operations["put_personas_active_settings_personas_active_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/personas/model": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Put Personas Model
         * @description 改写用哪一个模型（作者 11-12 补）。档案不在 422 `invalid_persona`；停用了、模型没勾的照存，回包的 `rewriteModelStatus` 说（同正文模型）。
         */
        put: operations["put_personas_model_settings_personas_model_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/personas/show-original": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Put Personas Show Original
         * @description 「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：开着时主请求期间前端先显示原回复，改写一开始换成人设回复；关着时主请求期间只说
         *     「正在生成回复…」。后端两种都照常推原回复。正在回答的那一轮照开跑时那一份（`navelstar.persona` 的 waiting 里带着），下一轮起用新的。
         */
        put: operations["put_personas_show_original_settings_personas_show_original_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/settings/personas/{persona_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Persona */
        put: operations["put_persona_settings_personas__persona_id__put"];
        post?: never;
        /**
         * Delete Persona Route
         * @description 删一个；删的是正在用的那一个，`activeId` 变 `null`（开关不动）。
         */
        delete: operations["delete_persona_route_settings_personas__persona_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/skills": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Skills */
        get: operations["get_skills_skills_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/skills/{skill_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Skill */
        get: operations["get_skill_skills__skill_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/skills/{skill_id}/enabled": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Skill Enabled */
        put: operations["put_skill_enabled_skills__skill_id__enabled_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/usage/books": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Usage Books */
        get: operations["usage_books_usage_books_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/usage/book": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Usage Book */
        get: operations["usage_book_usage_book_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/usage/prices": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Usage Prices */
        get: operations["get_usage_prices_usage_prices_get"];
        /** Put Usage Price */
        put: operations["put_usage_price_usage_prices_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Organizer Status */
        get: operations["get_organizer_status_organizer_status_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/chapters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Organizer Chapters */
        get: operations["get_organizer_chapters_organizer_chapters_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/names": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Organizer Names */
        get: operations["get_organizer_names_organizer_names_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/names/{name_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Organizer Name */
        get: operations["get_organizer_name_organizer_names__name_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/threads": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Organizer Threads */
        get: operations["get_organizer_threads_organizer_threads_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/map": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Organizer Map */
        get: operations["get_organizer_map_organizer_map_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/pause": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Organizer Pause */
        post: operations["post_organizer_pause_organizer_pause_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/resume": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Organizer Resume */
        post: operations["post_organizer_resume_organizer_resume_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/organizer/rebuild": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Organizer Rebuild */
        post: operations["post_organizer_rebuild_organizer_rebuild_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/model-status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Model Status */
        get: operations["get_agent_model_status_agent_model_status_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/chat": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Agent Chat
         * @description Dispatch an AG-UI request using server-owned conversation history.
         *
         *     往一条已删除的对话里接着说：409 `thread_deleted`，不开跑（单 35）；已归档的接着说就回到显示中。
         */
        post: operations["post_agent_chat_agent_chat_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/open-thread": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Open Thread
         * @description 上次开着哪条对话：`kind` 是 thread（`threadId` 那一条）/ list（停在对话目录）/ new（一条还没说过话的新对话）。记着的那一条已经不在了
         *     （删了、删掉了最后一轮）→ list，不报错；还没记过也是 list。
         */
        get: operations["get_open_thread_agent_open_thread_get"];
        /**
         * Put Open Thread
         * @description 记下开着哪条对话：thread 要带 `threadId`（第一轮还没跑完、库里还没有这一条的也收，读的时候才看在不在），list / new 不带——不合 422。
         *     几个标签页各写各的，后写的算。交回存下的那一份。
         */
        put: operations["put_open_thread_agent_open_thread_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Agent Threads */
        get: operations["list_agent_threads_agent_threads_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/mcp-refused": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** List Mcp Refused */
        get: operations["list_mcp_refused_agent_mcp_refused_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/length": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Thread Length */
        get: operations["get_agent_thread_length_agent_threads__thread_id__length_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/compress": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Compress Agent Thread */
        post: operations["compress_agent_thread_agent_threads__thread_id__compress_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/compress/undo": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Undo Agent Thread Compress */
        post: operations["undo_agent_thread_compress_agent_threads__thread_id__compress_undo_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/summary": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Thread Summary */
        get: operations["get_agent_thread_summary_agent_threads__thread_id__summary_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Thread */
        get: operations["get_agent_thread_agent_threads__thread_id__get"];
        put?: never;
        post?: never;
        /** Delete Agent Thread */
        delete: operations["delete_agent_thread_agent_threads__thread_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/handoffs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Handoffs */
        get: operations["get_agent_handoffs_agent_threads__thread_id__handoffs_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/handoffs/{handoff_id}/approve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Approve External Handoff
         * @description 作者在网页上批准**外部对话**（外面的 AI 工具经 MCP 开的）里的那张交接单（作者 11-26 定：外面那一路也走交接单；设计第五节 5.2）：核的几道同外面那一路
         *     `start_writing`（还待批准、版本对得上、不是只读锁定、交接笔记、写在哪 / 锁 / 照应的前文），过了就改成正在写、后台占着，等外面的工具来拿写作要求
         *     （不再弹框）；30 分钟没来拿回到待批准。网页里自己的对话照旧在对话里点批准（`forwardedProps.approveHandoff`），不走这一条。
         *     - 不是外部对话、没有这一张：404；不是待批准、版本对不上：409 `handoff_conflict`（带现在那一份）；只读锁定、写在哪对不上、锁着：409 `handoff_refused`。
         */
        post: operations["approve_external_handoff_agent_threads__thread_id__handoffs__handoff_id__approve_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/handoffs/{handoff_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /**
         * Patch Agent Handoff
         * @description 作者改交接单：整份替换，查法同 `draft_handoff`（写在哪、锁、段号、交接笔记必填；「写在哪」没动的不核死段号）。`version` 不是现在那一版、或者它已经不是待批准的了：409，
         *     带上现在那一份（`current`）。成了版本加一、`editedBy: author`，回新的那一份。
         */
        patch: operations["patch_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__patch"];
        trace?: never;
    };
    "/agent/threads/{thread_id}/handoffs/{handoff_id}/discard": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Discard Agent Handoff
         * @description 作者放弃这一张：待批准 → 放弃了，能撤回（`…/restore`，作者 10-28）；写好了没加入提议列表的内容照留（~~跟着清空~~）。不是待批准的：409，带上现在那一份。
         */
        post: operations["discard_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__discard_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/handoffs/{handoff_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Restore Agent Handoff
         * @description 作者撤回放弃（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）：放弃了 → 待批准，版本号不变，写好了没加入提议列表的内容（有的话）还在。
         *     不是放弃了的：409 `handoff_conflict`，带上现在那一份。只读锁定同放弃那一路：不拦（只是改这张交接单的状态，不碰作品、不调模型）。
         */
        post: operations["restore_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/handoffs/{handoff_id}/record": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Record Agent Handoff
         * @description 作者点「加入提议列表」（~~「再记一次」~~，作者 10-28 改名；单子 order-be-keep-unrecorded-prose）：正文模型写好了、没加入提议列表的那一份
         *     （`unrecordedProse`），照这张交接单**现在**的位置再加一次（锁照查，写在哪和书对不上的对着现在的书放，`writer.record_prose`），不调正文模型、不花钱。加进最近一次起草 / 改
         *     这张交接单的那一轮（卡就画在那一轮）。
         *     - 加成了：写好了、挂上那条提议、`unrecordedProse` 清空，回那一份；
         *     - 加不进去：422 `{error, detail, current}`，原因记进 `lastError`，正文照留；
         *     - 只读锁定：409 `{error: "readonly", detail, current}`；不是待批准（放弃了的先撤回）、手上没有没加进去的正文：409 `handoff_conflict`。
         */
        post: operations["record_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__record_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/runs/{run_id}/meta": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Round Meta */
        get: operations["get_agent_round_meta_agent_threads__thread_id__runs__run_id__meta_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/auto-step": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Auto Step */
        post: operations["post_auto_step_agent_threads__thread_id__auto_step_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/auto-step/stop": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Auto Step Stop */
        post: operations["post_auto_step_stop_agent_threads__thread_id__auto_step_stop_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/runs/{run_id}/settled": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Run Settled */
        get: operations["get_agent_run_settled_agent_threads__thread_id__runs__run_id__settled_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/runs/{run_id}/title": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Agent Run Title */
        get: operations["get_agent_run_title_agent_threads__thread_id__runs__run_id__title_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/threads/{thread_id}/rounds/{round_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete Agent Round */
        delete: operations["delete_agent_round_agent_threads__thread_id__rounds__round_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/debug/threads": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Debug Threads
         * @description 这本书的全部对话和「技术信息」那一行要的几个数。
         */
        get: operations["get_debug_threads_agent_debug_threads_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/debug/rounds": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Debug Rounds
         * @description 一条对话的全部轮次（含已删除的）。没有这条对话 404。
         */
        get: operations["get_debug_rounds_agent_debug_rounds_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/debug/round": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Debug Round
         * @description 一轮发给 AI 的全部内容，分七块。没有这一轮 404；存下的消息读不出来 422。
         */
        get: operations["get_debug_round_agent_debug_round_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/manage/threads": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * List Managed Agent Threads
         * @description 全部对话，最近说过的在前。`status` 只看那一种；`q` 按第一句搜（最早那一轮作者的话，含已删除的那一轮，不分大小写）。
         */
        get: operations["list_managed_agent_threads_agent_manage_threads_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/manage/threads/{thread_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Managed Agent Thread
         * @description 读一条对话（什么状态都行，时间线上点对话名也开这里）：全部轮次，已删除的 `deleted: true`；全部交接单。没有这条对话 404。
         */
        get: operations["get_managed_agent_thread_agent_manage_threads__thread_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/manage/threads/{thread_id}/archive": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Archive Agent Thread
         * @description 归档：显示中 → 已归档（不在协作栏列表里，内容一样不少；接着说就自动回到显示中）。不是显示中的 409 `wrong_status`。
         */
        post: operations["archive_agent_thread_agent_manage_threads__thread_id__archive_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/manage/threads/{thread_id}/unarchive": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Unarchive Agent Thread
         * @description 取消归档：已归档 → 显示中（不自动钉成开着的那一条）。不是已归档的 409。
         */
        post: operations["unarchive_agent_thread_agent_manage_threads__thread_id__unarchive_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/manage/threads/{thread_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Restore Agent Thread
         * @description 撤回删除整条：已删除 → 显示中（不自动钉）；单删过的那几轮照旧是已删除。不是已删除的 409。
         */
        post: operations["restore_agent_thread_agent_manage_threads__thread_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/agent/manage/threads/{thread_id}/rounds/{round_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Restore Agent Round
         * @description 撤回删除一轮：回到原来的位置，下一轮又发给模型；这条对话整条删了的话一起回到显示中。回这一条对话。没有这一轮 404；这一轮没删 409。
         */
        post: operations["restore_agent_round_agent_manage_threads__thread_id__rounds__round_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get History */
        get: operations["get_history_history_get"];
        put?: never;
        /** Post History */
        post: operations["post_history_history_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/timeline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get History Timeline */
        get: operations["get_history_timeline_history_timeline_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/current": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get History Current */
        get: operations["get_history_current_history_current_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/compare": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get History Compare
         * @description 不带 q / change / kind 同从前。带了：`changes` 只剩对得上的那几条；`counts` / `plus` / `minus` / `chapterIds` 照旧是整份清单的（筛选旁边的数）。
         */
        get: operations["get_history_compare_history_compare_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/item": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get History Item
         * @description 这一样在各份存档里的样子（单 31 第二步 ③）。哪一份里都没有、现在也没有：404。
         */
        get: operations["get_history_item_history_item_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/{version_id}/take-back": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get History Take Back
         * @description 「只拿回这一样」的预览（单 31 第二步 ②），不写：会变什么、有哪些牵连要一起拿回、拿不拿得回。
         */
        get: operations["get_history_take_back_history__version_id__take_back_get"];
        put?: never;
        /**
         * Post History Take Back
         * @description 「只拿回这一样」（单 31 第二步 ②）：先存「还原前」，再在一个事务里把这一条（和勾上的牵连）换回 / 放回那一份里的样子。
         *     牵连没勾全 409 `needs_more`（带 `needs`）；拿不回 409 `cannot_take_back`（`detail` 一句人话）。规矩见 `history_item.py` 文件头。
         */
        post: operations["post_history_take_back_history__version_id__take_back_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/compare/entry": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get History Compare Entry */
        get: operations["get_history_compare_entry_history_compare_entry_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/{version_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Delete History */
        delete: operations["delete_history_history__version_id__delete"];
        options?: never;
        head?: never;
        /** Patch History */
        patch: operations["patch_history_history__version_id__patch"];
        trace?: never;
    };
    "/history/{version_id}/restore-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get History Restore Impact */
        get: operations["get_history_restore_impact_history__version_id__restore_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/history": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Chapter History Route */
        get: operations["get_chapter_history_route_chapters__chapter_id__history_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/history/{version_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Chapter History Detail Route */
        get: operations["get_chapter_history_detail_route_chapters__chapter_id__history__version_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/{version_id}/chapters/{chapter_id}/take-back": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Chapter Take Back
         * @description 「只拿回这一章」：先存「还原前」，再把这一章的正文和节拍一趟换回那一份的样子（规矩见 `take_back.py` 文件头）。
         */
        post: operations["post_chapter_take_back_history__version_id__chapters__chapter_id__take_back_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/history/{version_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post History Restore */
        post: operations["post_history_restore_history__version_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-sets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Change Sets */
        get: operations["get_change_sets_change_sets_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-sets/{set_id}/items": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Change Set Items */
        get: operations["get_change_set_items_change_sets__set_id__items_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Change Items */
        get: operations["get_change_items_change_items_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Change Item */
        get: operations["get_change_item_change_items__item_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Patch Change Item Status */
        patch: operations["patch_change_item_status_change_items__item_id__status_patch"];
        trace?: never;
    };
    "/change-items/{item_id}/revert": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Change Item Revert */
        post: operations["post_change_item_revert_change_items__item_id__revert_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}/reject-versions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Change Item Reject Versions */
        post: operations["post_change_item_reject_versions_change_items__item_id__reject_versions_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tombstones/{tombstone_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Tombstone */
        get: operations["get_tombstone_tombstones__tombstone_id__get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}/restore-removed": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Restore Removed */
        post: operations["post_restore_removed_change_items__item_id__restore_removed_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/deletions/impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Deletion Impact
         * @description 批量删除的影响面（单子 order-batch-delete-be，PLAN 3.1）：只读。按类合起来的数，每样只数一次（`batch_delete.impact`）；批里已经不在的列在 `missing`。
         */
        post: operations["post_deletion_impact_deletions_impact_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/deletions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Deletions
         * @description 作者自己多选删除那一批（PLAN 3.2）：一个事务全写或全不写，墓碑同一个批号。有一样已经不在：409 `changed`，一个字不写，`missing` 是哪几样。
         *     锁、只读锁定不拦（只管 AI）。
         */
        post: operations["post_deletions_deletions_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/deletions/{batch_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Deletion Batch Restore
         * @description 整批拿回（PLAN 3.3、5.1）：倒着逐块放回、一个事务。没有这一批 404；拿回过 409 `already_restored`；书变了、哪一块对不上 409 `already_modified`
         *     （`detail` 人话，整批一个字不写）。
         */
        post: operations["post_deletion_batch_restore_deletions__batch_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/tombstones/{tombstone_id}/restore": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Tombstone Restore
         * @description 通用的墓碑复原口子（CONTROL 10-06）：作者自己删了之后的 ⌘Z——大纲上删节点（`DELETE /plan-nodes/{id}?tombstone=1`）、
         *     设定页删概念卡（`DELETE /concepts/{id}?tombstone=1`，连带删掉的关系卡一起回来）。
         *
         *     墓碑不存在 404；409 的 `error` 分得开、`detail` 都是人话：种类不是这两种 `unsupported_kind`；已经复原过 `already_restored`；
         *     采纳 AI 提议时删的（有提议的采纳记录指着这一份，撤回在那张提议卡上）`adopted_proposal`；状态对不上 `already_modified`。
         *     收哪几种、为什么写在 `tombstone.GENERIC_RESTORE_KINDS` 头上。
         */
        post: operations["post_tombstone_restore_tombstones__tombstone_id__restore_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}/restore-structure": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Restore Structure */
        post: operations["post_restore_structure_change_items__item_id__restore_structure_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/structure-undo": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Chapter Structure Undo
         * @description 撤回作者自己拆的一章 / 合的几章 / 并入下一章的那一下：`kind` 是 `chapterSplit`（拆分内容独立成章）、`chapterMerge`（合）或
         *     `chapterSplitIntoNext`（拆分内容并入下一章），`before` / `after` 原样带那一下回包里的两格。回包 `ChapterStructureUndoResponse`（新的 revision、
         *     还原后的那一份结构，等于 `before`；~~同 AI 采纳的撤回 `RestoreStructureResponse`~~，那一条不回并入下一章那一种）。书在那之后被动过（那几章、它们的节拍、对应正文、同卷的先后，哪一样不再是 `after`）→
         *     409 `already_modified`，一笔不写。`before` / `after` 不是同一下拆合的前后 → 422 `constraint_violated`（`detail` 是 `not_this_change`），一笔不写。
         */
        post: operations["post_chapter_structure_undo_chapters_structure_undo_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/adopt": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Change Items Adopt */
        post: operations["post_change_items_adopt_change_items_adopt_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/batches/{batch_id}/undo": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Change Item Batch Undo
         * @description 「撤回这一批」（单子 order-batch-delete-be 第 4 条）：这一趟一起采纳的倒着逐条撤回；撞上撤不回的停在那儿，前面撤回的照旧撤回了（`adopt.undo_batch`）。
         *     没有这一批 404。
         */
        post: operations["post_change_item_batch_undo_change_items_batches__batch_id__undo_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}/undo-check": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Change Item Undo Check */
        get: operations["get_change_item_undo_check_change_items__item_id__undo_check_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}/undo": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Change Item Undo */
        post: operations["post_change_item_undo_change_items__item_id__undo_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/change-items/{item_id}/payload": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Patch Change Item Payload */
        patch: operations["patch_change_item_payload_change_items__item_id__payload_patch"];
        trace?: never;
    };
    "/change-items/{item_id}/payload/reset": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Change Item Payload Reset */
        post: operations["post_change_item_payload_reset_change_items__item_id__payload_reset_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/work": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Work */
        get: operations["get_work_work_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Patch Work */
        patch: operations["patch_work_work_patch"];
        trace?: never;
    };
    "/today-words": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Today Words
         * @description 今天写了多少字（CHAPTERSTATE 第 2 节，`daily_words`）：今天的起点和此刻的全书字数。只读：今天还没改过书就是 `baseline: null`，不替它记。
         */
        get: operations["get_today_words_today_words_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/work/revision": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Work Revision
         * @description 书现在的 revision 和开着的书的代次：页面拿它和手上的比，变了才整本重读。
         */
        get: operations["get_work_revision_work_revision_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/app/version": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get App Version
         * @description 服务这边是哪一版（单子 order-stale-page-cache）：便携版是版本号（如 `20261113-1a89081`），开发时是 `dev`。页面拿它和自己打包时记下的版本比，
         *     对不上就是浏览器给的旧页面，刷新一次。
         */
        get: operations["get_app_version_app_version_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/app/changelog": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get App Changelog
         * @description 这一版的更新说明（EXP-BATCH46 第 2 条）：设置里「关于」那一页、升级提示的「看看改了什么」读它。只读；开发时没有说明，`changelog` 是空串。
         */
        get: operations["get_app_changelog_app_changelog_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/update/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Update Status */
        get: operations["get_update_status_update_status_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/update/seen": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Update Seen */
        post: operations["post_update_seen_update_seen_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/ai-mode": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Ai Mode
         * @description 这本书现在是哪一档（作者 10-26：只读锁定 / 允许修改·复核 / 允许修改·连贯；全自动模式是「跑一次」，不在这里）。没换过档的照旧的只读锁定升上来。
         */
        get: operations["get_ai_mode_ai_mode_get"];
        /**
         * Put Ai Mode
         * @description 换档：整本书、所有对话一个档。review / continuous 时「允许修改」的子选项跟着记下；只读锁定那一格（`global_lock`）跟着写，旧版本程序认它。
         *     档真变了记一行换档（对话里「从 A 换到 B」）。还在等批准的交接单不动：换到连贯修改，它们也不会自己开写。回换完的那一份。
         */
        put: operations["put_ai_mode_ai_mode_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/locks/toggle": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Lock Toggle
         * @description 点一下（层次多选那一套，`locks.toggled_locks`）：一个事务里写完，回新的 revision 和这一下之后的显式锁。作者从界面点，不经过 AI。
         */
        post: operations["post_lock_toggle_locks_toggle_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/concepts": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Concept */
        post: operations["post_concept_concepts_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/concepts/{concept_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Concept */
        delete: operations["remove_concept_concepts__concept_id__delete"];
        options?: never;
        head?: never;
        /** Patch Concept */
        patch: operations["patch_concept_concepts__concept_id__patch"];
        trace?: never;
    };
    "/concepts/{concept_id}/delete-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Concept Delete Impact */
        get: operations["get_concept_delete_impact_concepts__concept_id__delete_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/relations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Relation */
        post: operations["post_relation_relations_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/relations/{relation_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Relation */
        delete: operations["remove_relation_relations__relation_id__delete"];
        options?: never;
        head?: never;
        /** Patch Relation */
        patch: operations["patch_relation_relations__relation_id__patch"];
        trace?: never;
    };
    "/card-categories": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Card Categories */
        get: operations["get_card_categories_card_categories_get"];
        put?: never;
        /** Post Card Category */
        post: operations["post_card_category_card_categories_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/card-categories/{category_id}/fields-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Card Category Fields Impact
         * @description 把这个分类的字段表换成 `fields`，会清掉几张卡上的值（只算，不写）。删字段 / 删选项的确认框用。
         */
        post: operations["post_card_category_fields_impact_card_categories__category_id__fields_impact_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/card-categories/order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Card Category Order */
        put: operations["put_card_category_order_card_categories_order_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/card-categories/{category_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Card Category */
        delete: operations["remove_card_category_card_categories__category_id__delete"];
        options?: never;
        head?: never;
        /** Patch Card Category */
        patch: operations["patch_card_category_card_categories__category_id__patch"];
        trace?: never;
    };
    "/card-categories/{category_id}/delete-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * Get Card Category Delete Impact
         * @description 删这个分类会怎样：几张卡会变成未分类，其中几张卡上的几格字段值会一起清掉（只算，不写）。删分类确认框用。
         */
        get: operations["get_card_category_delete_impact_card_categories__category_id__delete_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/cards/{kind}/{card_id}/text": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Put Card Text
         * @description 写卡描述：`timePointId` 为空写最初那一份，否则整份换掉那个时间点的那一版。卡不在 404 `not_found`；卡在、那个时间点书里已经没有了
         *     404 `time_point_not_found`（先查卡，两样都不在时说卡不在）；时间点是文件夹 422 `constraint_violated`。
         */
        put: operations["put_card_text_cards__kind___card_id__text_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/cards/{kind}/{card_id}/field-values": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Card Field Values */
        put: operations["put_card_field_values_cards__kind___card_id__field_values_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/cards/{kind}/{card_id}/snapshots/{time_point_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Card Snapshot */
        delete: operations["remove_card_snapshot_cards__kind___card_id__snapshots__time_point_id__delete"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/cards/{kind}/{card_id}/existence-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Card Existence Impact */
        get: operations["get_card_existence_impact_cards__kind___card_id__existence_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/cards/{kind}/{card_id}/existence": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        /** Patch Card Existence */
        patch: operations["patch_card_existence_cards__kind___card_id__existence_patch"];
        trace?: never;
    };
    "/writing-rules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Writing Rule */
        post: operations["post_writing_rule_writing_rules_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/writing-rules/{rule_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Writing Rule */
        delete: operations["remove_writing_rule_writing_rules__rule_id__delete"];
        options?: never;
        head?: never;
        /** Patch Writing Rule */
        patch: operations["patch_writing_rule_writing_rules__rule_id__patch"];
        trace?: never;
    };
    "/materials": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Material */
        post: operations["post_material_materials_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/materials/{material_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Material */
        delete: operations["remove_material_materials__material_id__delete"];
        options?: never;
        head?: never;
        /** Patch Material */
        patch: operations["patch_material_materials__material_id__patch"];
        trace?: never;
    };
    "/materials/order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Material Order */
        put: operations["put_material_order_materials_order_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/notes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Note */
        post: operations["post_note_notes_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/notes/{note_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Note */
        delete: operations["remove_note_notes__note_id__delete"];
        options?: never;
        head?: never;
        /** Patch Note */
        patch: operations["patch_note_notes__note_id__patch"];
        trace?: never;
    };
    "/notes/{note_id}/location": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Note Location */
        put: operations["put_note_location_notes__note_id__location_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/note-folders": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Note Folder */
        post: operations["post_note_folder_note_folders_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/note-folders/{folder_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Note Folder */
        delete: operations["remove_note_folder_note_folders__folder_id__delete"];
        options?: never;
        head?: never;
        /** Patch Note Folder */
        patch: operations["patch_note_folder_note_folders__folder_id__patch"];
        trace?: never;
    };
    "/note-folders/{folder_id}/location": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Note Folder Location */
        put: operations["put_note_folder_location_note_folders__folder_id__location_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/volumes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Volume */
        post: operations["post_volume_volumes_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/volumes/{volume_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Volume */
        delete: operations["remove_volume_volumes__volume_id__delete"];
        options?: never;
        head?: never;
        /** Patch Volume */
        patch: operations["patch_volume_volumes__volume_id__patch"];
        trace?: never;
    };
    "/volumes/order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Volume Order */
        put: operations["put_volume_order_volumes_order_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Chapter */
        post: operations["post_chapter_chapters_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/merge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Chapter Merge */
        post: operations["post_chapter_merge_chapters_merge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/split": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Chapter Split
         * @description 拆分内容独立成章（作者 11-12 拆章重做；合同 contracts/structure-ops.json `chapterSplit`）。只拆在两段之间；拆在节拍中间时带了
         *     `newBeatId` 就把那一拍拆成两段。撤销把回包的 `before` / `after` 带给 `POST /chapters/structure-undo`（kind `chapterSplit`）。
         */
        post: operations["post_chapter_split_chapters__chapter_id__split_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/split-into-next": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Chapter Split Into Next
         * @description 拆分内容并入下一章（作者 11-12 拆章重做；合同 contracts/structure-ops.json `chapterSplitIntoNext`）：`offset` 之后的正文挪到全书顺序的
         *     下一章开头（可以是下一卷第一章），两章正文、节拍、对应正文一个事务改完。全书最后一章 409 `no_next_chapter`。撤销把回包的 `before` /
         *     `after` 带给 `POST /chapters/structure-undo`（kind `chapterSplitIntoNext`）。
         */
        post: operations["post_chapter_split_into_next_chapters__chapter_id__split_into_next_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/beats/merge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Beat Merge */
        post: operations["post_beat_merge_beats_merge_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/beats/{beat_id}/split": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Beat Split */
        post: operations["post_beat_split_beats__beat_id__split_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/delete-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Chapter Delete Impact */
        get: operations["get_chapter_delete_impact_chapters__chapter_id__delete_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Chapter */
        delete: operations["remove_chapter_chapters__chapter_id__delete"];
        options?: never;
        head?: never;
        /** Patch Chapter */
        patch: operations["patch_chapter_chapters__chapter_id__patch"];
        trace?: never;
    };
    "/chapters/status": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /**
         * Put Chapter Statuses
         * @description 章节状态（CHAPTERSTATE）：章树右键、正文抬头改的那一档，几章一起改是一笔。只是一个标记，不锁正文；有一章不在 404、一章都不写。
         *     AI 和外面接进来的工具没有改它的路（读得到：章列表里带着）。
         */
        put: operations["put_chapter_statuses_chapters_status_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/location": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Chapter Location */
        put: operations["put_chapter_location_chapters__chapter_id__location_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/text": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Chapter Text */
        put: operations["put_chapter_text_chapters__chapter_id__text_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/volumes/{volume_id}/outline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Volume Outline */
        put: operations["put_volume_outline_volumes__volume_id__outline_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/outline": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Chapter Outline */
        put: operations["put_chapter_outline_chapters__chapter_id__outline_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/beats": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Beat */
        post: operations["post_beat_chapters__chapter_id__beats_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/beats/{beat_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Beat */
        delete: operations["remove_beat_beats__beat_id__delete"];
        options?: never;
        head?: never;
        /** Patch Beat */
        patch: operations["patch_beat_beats__beat_id__patch"];
        trace?: never;
    };
    "/chapters/{chapter_id}/beats/order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Beat Order */
        put: operations["put_beat_order_chapters__chapter_id__beats_order_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/chapters/{chapter_id}/beat-ranges": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Beat Ranges */
        put: operations["put_beat_ranges_chapters__chapter_id__beat_ranges_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/story-lines": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Story Line */
        post: operations["post_story_line_story_lines_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/story-lines/{line_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Story Line */
        delete: operations["remove_story_line_story_lines__line_id__delete"];
        options?: never;
        head?: never;
        /** Patch Story Line */
        patch: operations["patch_story_line_story_lines__line_id__patch"];
        trace?: never;
    };
    "/story-lines/{line_id}/fields-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /**
         * Post Story Line Fields Impact
         * @description 把这条线的节点模板换成 `fields`，会清掉几个节点上的值（只算，不写）。删字段 / 删选项的确认框用（C2 B 步）。
         */
        post: operations["post_story_line_fields_impact_story_lines__line_id__fields_impact_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/story-lines/{line_id}/delete-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Story Line Delete Impact */
        get: operations["get_story_line_delete_impact_story_lines__line_id__delete_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/story-lines/order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Story Line Order */
        put: operations["put_story_line_order_story_lines_order_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/plan-nodes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Plan Node */
        post: operations["post_plan_node_plan_nodes_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/plan-nodes/{node_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Plan Node */
        delete: operations["remove_plan_node_plan_nodes__node_id__delete"];
        options?: never;
        head?: never;
        /** Patch Plan Node */
        patch: operations["patch_plan_node_plan_nodes__node_id__patch"];
        trace?: never;
    };
    "/plan-nodes/{node_id}/move": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Plan Node Move */
        post: operations["post_plan_node_move_plan_nodes__node_id__move_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/story-lines/{line_id}/node-order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Node Order */
        put: operations["put_node_order_story_lines__line_id__node_order_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/plan-nodes/{node_id}/text-refs": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Text Ref */
        post: operations["post_text_ref_plan_nodes__node_id__text_refs_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/text-refs/{ref_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Text Ref */
        delete: operations["remove_text_ref_text_refs__ref_id__delete"];
        options?: never;
        head?: never;
        /** Patch Text Ref */
        patch: operations["patch_text_ref_text_refs__ref_id__patch"];
        trace?: never;
    };
    "/plan-nodes/{node_id}/text-refs/order": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Text Ref Order */
        put: operations["put_text_ref_order_plan_nodes__node_id__text_refs_order_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/time-nodes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Time Node */
        post: operations["post_time_node_time_nodes_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/time-nodes/{node_id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** Remove Time Node */
        delete: operations["remove_time_node_time_nodes__node_id__delete"];
        options?: never;
        head?: never;
        /** Patch Time Node */
        patch: operations["patch_time_node_time_nodes__node_id__patch"];
        trace?: never;
    };
    "/time-nodes/{node_id}/location": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** Put Time Node Location */
        put: operations["put_time_node_location_time_nodes__node_id__location_put"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/time-nodes/{node_id}/location-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Time Node Location Impact */
        get: operations["get_time_node_location_impact_time_nodes__node_id__location_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/time-nodes/{node_id}/dissolve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Time Node Dissolve */
        post: operations["post_time_node_dissolve_time_nodes__node_id__dissolve_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/time-nodes/{node_id}/regroup": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** Post Time Node Regroup */
        post: operations["post_time_node_regroup_time_nodes__node_id__regroup_post"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/time-nodes/{node_id}/delete-impact": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** Get Time Node Impact */
        get: operations["get_time_node_impact_time_nodes__node_id__delete_impact_get"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        /**
         * ActiveSummary
         * @description 正在用的那一份摘要（单 33 第二步 ⑤）：管第 `first_round`–`last_round` 轮（显示中的轮次从 1 数），分隔线画在 `last_round_id` 那一轮后面。
         */
        ActiveSummary: {
            /** Summaryid */
            summaryId: string;
            /** Firstround */
            firstRound: number;
            /** Lastround */
            lastRound: number;
            /** Lastroundid */
            lastRoundId: string;
            /**
             * Reason
             * @description 为什么压的：auto 过了自动线 / manual 作者点的 / too_long 一轮因为太长失败。
             * @enum {string}
             */
            reason: "auto" | "manual" | "too_long";
            /** Createdat */
            createdAt: string;
            /**
             * Model
             * @description 压的那一下用的模型名（服务商回包里说的）；不知道是 null。
             */
            model: string | null;
            /**
             * Inputtokens
             * @description 压的那一下用了多少（同每轮气泡底下那一行）；服务商没报是 null。
             */
            inputTokens: number | null;
            /** Outputtokens */
            outputTokens: number | null;
            /** Cachereadtokens */
            cacheReadTokens: number | null;
        };
        /**
         * AdoptBatchUndoResponse
         * @description `POST /change-items/batches/{batchId}/undo`「撤回这一批」：倒着逐条撤回，已经各自撤回过的跳过；撞上撤不回的那一条停在那儿（前面撤回的照旧撤回了）。
         */
        AdoptBatchUndoResponse: {
            /** Batchid */
            batchId: string;
            /**
             * Undone
             * @description 撤回了的条目 id，照撤的先后（倒着）。
             */
            undone: string[];
            /**
             * Skipped
             * @description 已经不是已采纳的（各自撤回过），跳过。
             */
            skipped: string[];
            /**
             * Stoppedat
             * @description 停在哪一条（撤不回的那一条）；全撤回了是 null。
             */
            stoppedAt: string | null;
            /**
             * Code
             * @description 停下那一条是哪一种撤不回（同单条撤回的 code）；全撤回了是 null。
             */
            code: ("missing" | "not_adopted" | "no_application" | "not_on_backend" | "modified" | "locked" | "readonly" | "migration_busy" | "package_switched" | "no_point" | "write_failed" | "record_failed") | null;
            /**
             * Why
             * @description 停下那一条给作者看的那一句；全撤回了是 null。
             */
            why: string | null;
            /**
             * Reasons
             * @description 停下那一条哪几样变了（短语，给日志、测试看）。
             */
            reasons: string[];
            /**
             * Plain
             * @description reasons 说成的一句人话；没有是 null。
             */
            plain: string | null;
            /**
             * Revision
             * @description 走完以后作品的 revision。
             */
            revision: number;
            /**
             * Historyversionid
             * @description 这一趟打的「撤回变更前」那个历史点（整批一个）；一条都没走到写回是 null。
             */
            historyVersionId: string | null;
        };
        /**
         * AdoptBody
         * @description 卡上「应用」那一路（`POST /change-items/adopt`）。前端逐条调，`batch` 给这一趟剩下的那几条（只拿来给「应用变更前」那个点起名字）。
         */
        AdoptBody: {
            /**
             * Itemids
             * @description 按先后逐条采纳；一条不成就停，前面写成的不回滚。
             */
            itemIds: string[];
            /**
             * Seen
             * @description 按条目 id：按下那一刻卡上是哪一种。没给的那一条当 ready 看（最严的那一档）。
             */
            seen?: {
                [key: string]: components["schemas"]["AdoptSeen"];
            } | null;
            /**
             * Batch
             * @description 这一趟要应用的那几条（从这一条起还没走的）；不给就是 itemIds。
             */
            batch?: string[] | null;
            /**
             * Batchid
             * @description 这一趟一起采纳的批号（单子 order-batch-delete-be）：「全部应用」逐条调时每一次带同一个，「撤回这一批」认它。一次给了好几条又没带，后端自己起一个；单采纳一条不带就不记批。
             */
            batchId?: string | null;
        };
        /**
         * AdoptResponse
         * @description `POST /change-items/adopt`：按 `itemIds` 的先后逐条做，一条不成就停，前面写成的不回滚（同「一起采纳」）。
         */
        AdoptResponse: {
            /**
             * Results
             * @description 走到的那几条，先后同 itemIds；停下那一条是最后一条，后面没走的不在里面。
             */
            results: components["schemas"]["AdoptResult"][];
            /**
             * Stoppedat
             * @description 停在 itemIds 的第几条（从 0 数，就是 results 最后那一条）；全成了是 null。
             */
            stoppedAt: number | null;
            /**
             * Revision
             * @description 这一趟走完以后作品的 revision。
             */
            revision: number;
            /**
             * Historyversionid
             * @description 这一趟打的、或沿用的「应用变更前」那个历史点；一条都没走到写书那一步是 null。
             */
            historyVersionId: string | null;
            /**
             * Batchid
             * @description 这一趟一起采纳的批号（请求里带的 batchId；一次给了好几条又没带时后端起的）：「撤回这一批」认它。一条一条单采纳没带是 null。
             */
            batchId?: string | null;
        };
        /**
         * AdoptResult
         * @description 一趟采纳里的一条。
         */
        AdoptResult: {
            /** Itemid */
            itemId: string;
            /**
             * Outcome
             * @enum {string}
             */
            outcome: "adopted" | "refused";
            /**
             * Code
             * @description 没采纳成时是哪一种；采纳成了是 null。
             */
            code: ("missing" | "other_thread" | "not_pending" | "not_on_backend" | "locked" | "readonly" | "migration_busy" | "package_switched" | "target_missing" | "ambiguous" | "unrecognised" | "stale" | "needs_author" | "no_point" | "write_failed" | "record_failed") | null;
            /**
             * Why
             * @description 没采纳成时给作者看的那一句；采纳成了是 null。
             */
            why: string | null;
            /** @description 这一条现在的样子（采纳成了就是已采纳那一份）；提议不见了是 null。 */
            item: components["schemas"]["ChangeItemView"] | null;
        };
        /**
         * AdoptSeen
         * @description 作者按下「应用」那一刻卡上是哪一种（设计 2.2）：后端照它重判，取代前端的 `applyNow`。
         *
         *     后端此刻判成 `ready` 照写；`drifted` 只在这里也是 `drifted` 时写（作者对着「原文已变」按的「覆盖应用」），这里是 `ready` 就不写、回 `stale`；
         *     `ambiguous` 只在这里也是 `ambiguous`、带着作者指的第几处、而且那一章正文的指纹没变时，照那一处写。
         */
        AdoptSeen: {
            /**
             * Outcome
             * @enum {string}
             */
            outcome: "ready" | "drifted" | "ambiguous";
            /**
             * Occurrence
             * @description ambiguous：作者指的是同一章里第几处（从 0 数，按在正文里的先后）。
             */
            occurrence?: number | null;
            /**
             * Texthash
             * @description ambiguous：按下那一刻那一章正文的 sha256（UTF-8，十六进制小写）。
             */
            textHash?: string | null;
            /**
             * Confirminverted
             * @description 挪时间点（第 5 批）：作者确认过、挪了以后在场区间会颠倒的那几张卡的 id（前端先问 location-impact、弹框）。照这一刻的书会颠倒的没被它全盖住就不写、回 stale。
             */
            confirmInverted?: string[] | null;
            /**
             * Dropvalues
             * @description 换故事线节点模板 / 分类字段表（第 5 批）：作者认了清掉填过的值（前端先问 fields-impact、弹框）。照这一刻的书会清值而这里不是 true 就不写、回 stale。
             */
            dropValues?: boolean | null;
        };
        /**
         * AgentAutoStep
         * @description 读对话时挂在一轮后面的替身那一步（`collab.auto_step`）：成了的 `next` 有值、`error` 是 `null`；出错的反过来。
         */
        AgentAutoStep: {
            /** Runid */
            runId: string;
            /** Step */
            step: number;
            /** Goal */
            goal: string;
            /** Decisions */
            decisions: components["schemas"]["AutoStepDecision"][];
            /** Dropped */
            dropped: components["schemas"]["AutoStepDropped"][];
            /** Next */
            next: (components["schemas"]["AutoStepSay"] | components["schemas"]["AutoStepStop"] | components["schemas"]["AutoStepAuthorStopped"]) | null;
            error: components["schemas"]["AutoStepError"] | null;
            /** Createdat */
            createdAt: string;
        };
        /**
         * AgentForcedSkill
         * @description 这一轮作者在「上下文」里点名直接带上的一项技能（作者 10-10）。
         */
        AgentForcedSkill: {
            /** Id */
            id: string;
            /** Name */
            name: string;
        };
        /**
         * AgentHandoff
         * @description 一张交接单（`handoff_store`，作者 10-26 再改：交接分两段）。`status`：pending 待批准 / writing 正在写 / written 写成（`proposalItemId` 是记成的那一条提议）/
         *     discarded 作者放弃了（能撤回到 pending，作者 10-28）；`editedBy`：最后是 ai 还是 author 改的；`version` 每改一次加一，作者改、批准都要带着它；`lastError`
         *     是上一次没写成的那句话。
         */
        AgentHandoff: {
            /** Id */
            id: string;
            /** Threadid */
            threadId: string;
            /** Version */
            version: number;
            /**
             * Editedby
             * @enum {string}
             */
            editedBy: "ai" | "author";
            /**
             * Status
             * @enum {string}
             */
            status: "pending" | "writing" | "written" | "discarded";
            /** Createdroundid */
            createdRoundId: string;
            /** Updatedroundid */
            updatedRoundId: string | null;
            handoff: components["schemas"]["HandoffShape"];
            /** Proposalitemid */
            proposalItemId: string | null;
            lastError: components["schemas"]["HandoffLastError"] | null;
            /** Approvedby */
            approvedBy: ("author" | "continuous" | "auto") | null;
            /** Unrecordedprose */
            unrecordedProse: string | null;
        };
        /**
         * AgentModeChange
         * @description 换档那一刻（作者 10-26「换档那一刻在对话里留一行『从 A 换到 B』」）。全自动模式不存，`from` / `to` 只会是书里存的那三档。
         */
        AgentModeChange: {
            /** At */
            at: string;
            /**
             * From
             * @enum {string}
             */
            from: "readonly" | "review" | "continuous";
            /**
             * To
             * @enum {string}
             */
            to: "readonly" | "review" | "continuous";
        };
        /**
         * AgentRespondedModel
         * @description 服务商回包里说的一个模型名，这一轮里用了几次。
         */
        AgentRespondedModel: {
            /** Name */
            name: string;
            /** Requests */
            requests: number;
        };
        /** AgentRound */
        AgentRound: {
            /** Id */
            id: string;
            /** Createdat */
            createdAt: string;
            /** Focus */
            focus: {
                [key: string]: unknown;
            };
            /** Usermessage */
            userMessage: string;
            /** Contexttext */
            contextText: string;
            /** Segments */
            segments: components["schemas"]["AgentSegment"][];
            /** Toolcalls */
            toolCalls: components["schemas"]["AgentToolCall"][];
            /** Assistanttext */
            assistantText: string;
            /** Assistanttextunavailable */
            assistantTextUnavailable: boolean;
            /** Forcedskills */
            forcedSkills: components["schemas"]["AgentForcedSkill"][];
            quote: components["schemas"]["AgentRoundQuote"] | null;
            /** Mentions */
            mentions: components["schemas"]["AgentRoundMention"][];
            /** Ended */
            ended: ("stopped" | "failed") | null;
            usage: components["schemas"]["AgentRoundUsage"] | null;
            model: components["schemas"]["AgentRoundModel"] | null;
            writer: components["schemas"]["AgentRoundWriter"] | null;
            auto: components["schemas"]["AgentRoundAuto"] | null;
            /** Autosteps */
            autoSteps: components["schemas"]["AgentAutoStep"][];
            /** Mode */
            mode: ("readonly" | "review" | "continuous" | "auto") | null;
            persona: components["schemas"]["AgentRoundPersona"] | null;
        };
        /**
         * AgentRoundAuto
         * @description 这一轮是自动模式替作者发的（`forwardedProps.auto`，作者 10-21）：第几次自动跑（`runId`，前端起的）的第几步（从 1 起）。
         */
        AgentRoundAuto: {
            /** Runid */
            runId: string;
            /** Step */
            step: number;
        };
        /**
         * AgentRoundMention
         * @description 作者那句话里用 @ 点名的一样（作者 11-21，单子 order-mention-link；合同 `contracts/round-mentions.json`）：气泡上那一截画成带图标的链接，点了
         *     打开那一样。
         *
         *     `kind` 是哪一类，`targetId` 是那一样的 id，`label` 是存下时的名字（以后改名也照旧显示当时的）。`start` / `end` 是 `userMessage` 里那一截的
         *     UTF-16 下标（左闭右开，含「@」，那一截就是「@」+ `label`）。
         */
        AgentRoundMention: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "concept" | "relation" | "chapter" | "planNode" | "material" | "note";
            /** Targetid */
            targetId: string;
            /** Label */
            label: string;
            /** Start */
            start: number;
            /** End */
            end: number;
        };
        /**
         * AgentRoundMeta
         * @description 本次会话里刚回完的那一轮（`GET /agent/threads/{thread_id}/runs/{run_id}/meta`）：用了多少、用的哪个模型、怎么结束的、交接写正文用了多少。
         */
        AgentRoundMeta: {
            usage: components["schemas"]["AgentRoundUsage"] | null;
            model: components["schemas"]["AgentRoundModel"] | null;
            /** Ended */
            ended: ("stopped" | "failed") | null;
            writer: components["schemas"]["AgentRoundWriter"] | null;
            /** Mode */
            mode: ("readonly" | "review" | "continuous" | "auto") | null;
            persona: components["schemas"]["AgentRoundPersona"] | null;
        };
        /**
         * AgentRoundModel
         * @description 这一轮选的哪个模型、真用的哪个（`collab.round_model`，作者 2026-10-15：气泡上模型那一格，10-16 起在抬头那一行右边）。
         *
         *     `source`：`request`（这一轮请求里带了作者在界面上选的那一个）/ `settings`（没带，读的设置）/ `archive`（这张表出现之前的旧轮次，读的时候从
         *     存档推的回包模型名，`collab._archived_model_view`；选的哪个、思考深度都不知道，`model` / `reasoningEffort` 是 `null`、`sentEfforts` 是空的）。`model` / `reasoningEffort` 是选的那一个、
         *     照合同要发的那一档；`sentEfforts` 是每一次请求真发出去的那一档（服务商退过档的是退之后的，整格不发是 `null`）；`responded` 按用了几次排。
         */
        AgentRoundModel: {
            /**
             * Source
             * @enum {string}
             */
            source: "request" | "settings" | "archive";
            /** Profilename */
            profileName: string | null;
            /** Model */
            model: string | null;
            /** Reasoningeffort */
            reasoningEffort: string | null;
            /** Sentefforts */
            sentEfforts: (string | null)[];
            /** Responded */
            responded: components["schemas"]["AgentRespondedModel"][];
        };
        /**
         * AgentRoundPersona
         * @description 这一轮按人设改写的那一次（作者 11-12，单子 order-be-persona，合同 contracts/persona.json `round`）。
         *
         *     `text` 是「回复」那一栏显示的字：`status` 是 `ok` 时是改写的，`quote_changed`（引文被改）/ `failed`（没生成出来）时是原回复，`message` 是那一句
         *     上屏的话（`ok` 是 `null`）。`originalText` 是原回复（这一轮所有回复文字按先后拼起来，「查看原回复」）。`name` 是开跑那一刻用的那个人设的名字
         *     （以后改名、删掉照旧显示当时的）。`segments` / `assistantText` 照旧是原回复。
         */
        AgentRoundPersona: {
            /** Personaid */
            personaId: string;
            /** Name */
            name: string;
            /**
             * Status
             * @enum {string}
             */
            status: "ok" | "quote_changed" | "failed";
            /** Text */
            text: string;
            /** Originaltext */
            originalText: string;
            /** Message */
            message: string | null;
            usage: components["schemas"]["AgentRoundPersonaUsage"] | null;
        };
        /**
         * AgentRoundPersonaUsage
         * @description 按人设改写那一次用了多少（`collab.round_persona`）：用的是这一轮的对话模型（`profileName` / `model` 同 `model` 那一格选的那一个），四样 token
         *     `null` = 不知道（同 `usage`），`elapsedMs` 是改写那一次花了多久。`usage` 照旧只算主请求，两样分开画、作者看得出多花了多少。
         */
        AgentRoundPersonaUsage: {
            /** Profilename */
            profileName: string | null;
            /** Model */
            model: string | null;
            /** Inputtokens */
            inputTokens: number | null;
            /** Outputtokens */
            outputTokens: number | null;
            /** Cachereadtokens */
            cacheReadTokens: number | null;
            /** Cachewritetokens */
            cacheWriteTokens: number | null;
            /** Elapsedms */
            elapsedMs: number;
        };
        /**
         * AgentRoundQuote
         * @description 这一轮作者那句话引用的上文那一块（作者 10-11）：气泡顶上那一条引用块，点了跳回上文。
         *
         *     `kind`：`card` 指一条提议（`targetId` 是它的 id），`direction` 指一次 `offer_directions`（`targetId` 是那一次的工具调用 id）。
         *     `label` 是存下时的那几个字（卡以后改名也照旧显示当时的）。`choice` 只给 `direction`：点的是哪一个方向的 id，「其他：我自己说」是 `null`。
         */
        AgentRoundQuote: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "card" | "direction";
            /** Targetid */
            targetId: string;
            /** Label */
            label: string;
            /** Choice */
            choice: string | null;
        };
        /**
         * AgentRoundUsage
         * @description 这一轮用了多少（`collab.round_usage`，作者 2026-10-15：气泡最下面那一行 ↑ ↓ token、缓存、耗时、TPS）。
         *
         *     token 那四格 `null` = 不知道（服务商 / 中转没回），不是 0，界面上不画那一格。`elapsedMs` 从收到这一轮到存下；`firstTokenMs` 到模型吐出第一块，
         *     没吐过是 `null`。`tps` = 输出 token ÷ 出字那一段（首字到结束），不是 ÷ 总耗时；算不出是 `null`。
         *
         *     这张表出现之前的旧轮次（作者 10-16）：读的时候从存档推 token（`collab._archived_usage_view`），`elapsedMs` / `firstTokenMs` / `tps` 三格是 `null`
         *     （存档里没有首字、起点），界面不画。
         */
        AgentRoundUsage: {
            /** Requests */
            requests: number;
            /** Inputtokens */
            inputTokens: number | null;
            /** Outputtokens */
            outputTokens: number | null;
            /** Cachereadtokens */
            cacheReadTokens: number | null;
            /** Cachewritetokens */
            cacheWriteTokens: number | null;
            /** Elapsedms */
            elapsedMs: number | null;
            /** Firsttokenms */
            firstTokenMs: number | null;
            /** Tps */
            tps: number | null;
        };
        /**
         * AgentRoundWriter
         * @description 这一轮交接写正文用了多少（`collab.round_writer`，作者 10-26，单子 order-be-writer-model）：交给谁写、交接了几次、正文模型那几次的四样
         *     token（`null` = 不知道，同 `usage`）、交接花了多久（几次加总）。`usesChatModel`：`true` = 没选正文模型，用的是这一轮的对话模型。
         *     `usage` 照旧只算对话模型自己的，两样分开画、作者看得出这一轮用了两个模型。
         */
        AgentRoundWriter: {
            /** Profilename */
            profileName: string | null;
            /** Model */
            model: string | null;
            /** Reasoningeffort */
            reasoningEffort: string | null;
            /** Useschatmodel */
            usesChatModel: boolean;
            /** Calls */
            calls: number;
            /** Inputtokens */
            inputTokens: number | null;
            /** Outputtokens */
            outputTokens: number | null;
            /** Cachereadtokens */
            cacheReadTokens: number | null;
            /** Cachewritetokens */
            cacheWriteTokens: number | null;
            /** Elapsedms */
            elapsedMs: number;
        };
        /**
         * AgentRunSettled
         * @description `GET /agent/threads/{thread_id}/runs/{run_id}/settled` 的回包：等这一轮（前端发出去时带的 AG-UI runId）在后端收完——连同作者停下时
         *     还在线程里写书的那一笔（`decide_proposals`）——再回。`settled` 是 `false`：等满 `agent.RUN_SETTLE_SECONDS` 秒它还在跑（另一个标签页那一轮
         *     真的还在跑）。`adopted`：这一轮 AI 照作者的话采纳成了的条目 id（`decide_proposals` 结果里 `outcome` 是 `adopted` 的，按先后）；这一轮没存下
         *     （什么都没跑出来就停了）、不在这条对话里是 `[]`。
         */
        AgentRunSettled: {
            /** Runid */
            runId: string;
            /** Settled */
            settled: boolean;
            /** Adopted */
            adopted: string[];
        };
        /**
         * AgentRunTitle
         * @description `GET /agent/threads/{thread_id}/runs/{run_id}/title`（作者 11-18，单子 order-ai-thread-title）：一轮结束以后前端按这一轮发出去时带的 AG-UI runId
         *     来问，后端等这一轮收完、再等管这一轮的那一次起标题问完（最多 `thread_title.WAIT_SECONDS` 秒）才回。
         *
         *     - `title` / `titleAt`：这条对话现在的标题、最近一次换标题那一刻（没有是 null）。
         *     - `changed`：**这一轮结束以后 AI 真的换了标题**——前端只在它是 true 时做换标题的动效。回保持、超时、出错、没按格式回、这一轮根本不问（停掉的、出错的、
         *       继续抽卡 / 使用新版重做那种只换一张卡的）都是 false。连着两轮结束、中间那一轮跳过时，同一次换标题两轮问都是 true、`titleAt` 一样：按 `titleAt` 认
         *       是不是同一次。
         *     - `pending`：等满了管这一轮的那一次还没问完（前端可以再问一次）；进程重启过、不认得这个 runId 是 false、`changed` false。
         */
        AgentRunTitle: {
            /** Threadid */
            threadId: string;
            /** Runid */
            runId: string;
            /** Title */
            title: string | null;
            /** Titleat */
            titleAt: string | null;
            /** Changed */
            changed: boolean;
            /** Pending */
            pending: boolean;
        };
        /** AgentSegment */
        AgentSegment: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "thinking" | "tool" | "text";
            /** Text */
            text?: string | null;
            /** Name */
            name?: string | null;
            /** Args */
            args?: {
                [key: string]: unknown;
            } | null;
            /** Result */
            result?: unknown;
            /** Callid */
            callId?: string | null;
        };
        /** AgentSettingsBody */
        AgentSettingsBody: {
            /** Profileid */
            profileId?: string | null;
            /** Profilename */
            profileName?: string | null;
            /** Model */
            model?: string | null;
            /** Reasoningeffort */
            reasoningEffort?: ("low" | "medium" | "high" | "xhigh" | "max") | null;
        };
        /** AgentThread */
        AgentThread: {
            /** Threadid */
            threadId: string;
            /** Focus */
            focus: {
                [key: string]: unknown;
            };
            /** Rounds */
            rounds: components["schemas"]["AgentRound"][];
            /** Handoffs */
            handoffs: components["schemas"]["AgentHandoff"][];
            /** Modechanges */
            modeChanges: components["schemas"]["AgentModeChange"][];
            /** Title */
            title?: string | null;
            /** Titleat */
            titleAt?: string | null;
            source?: components["schemas"]["ThreadSourceView"] | null;
        };
        /** AgentThreadSummary */
        AgentThreadSummary: {
            /** Threadid */
            threadId: string;
            /** Focus */
            focus: {
                [key: string]: unknown;
            };
            /** Createdat */
            createdAt: string;
            /** Updatedat */
            updatedAt: string;
            /** Roundcount */
            roundCount: number;
            /** Firstmessage */
            firstMessage: string | null;
            /** Lastmessage */
            lastMessage?: string | null;
            /** Title */
            title?: string | null;
            /** Titleat */
            titleAt?: string | null;
            source?: components["schemas"]["ThreadSourceView"] | null;
        };
        /** AgentToolCall */
        AgentToolCall: {
            /** Name */
            name: string;
            /** Args */
            args: {
                [key: string]: unknown;
            } | null;
            /** Result */
            result: unknown;
        };
        /**
         * AiModeBody
         * @description 换档（作者 10-26，单子 order-be-ai-modes）：readonly / review / continuous。全自动模式不存（它是「跑一次」），不收。
         */
        AiModeBody: {
            /**
             * Mode
             * @enum {string}
             */
            mode: "readonly" | "review" | "continuous";
        };
        /**
         * AiModeState
         * @description `GET` / `PUT /ai-mode`：这本书现在是哪一档（作者 10-26，调研报告第十一节；单子 order-be-ai-modes）。全自动模式不在这里：它是「跑一次」，跑的那几轮
         *     请求里带 `forwardedProps.auto`。
         */
        AiModeState: {
            /**
             * Mode
             * @description readonly 只读锁定 / review 允许修改·复核（交接单要作者批准才写）/ continuous 允许修改·连贯（交接单起草了就写）。
             * @enum {string}
             */
            mode: "readonly" | "review" | "continuous";
            /**
             * Editmode
             * @description 上一次选的「允许修改」子选项：直接点「允许修改」沿用它；第一次是 review。
             * @enum {string}
             */
            editMode: "review" | "continuous";
            /**
             * Updatedat
             * @description 上一次换档的时间；还没换过（照旧的只读锁定升上来的、从来没开过）是 null。
             */
            updatedAt: string | null;
        };
        /** AnalysisPoint */
        AnalysisPoint: {
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Body */
            body: string;
            /** Evidence */
            evidence: string;
        };
        /**
         * AppChangelogResponse
         * @description `GET /app/changelog`（设置里「关于」那一页、升级提示的「看看改了什么」，EXP-BATCH46 第 2 条）：这一版的版本号和更新说明。只读。
         */
        AppChangelogResponse: {
            /**
             * Version
             * @description 同 `GET /app/version`：便携版是版本号，开发时是 `dev`。
             */
            version: string;
            /**
             * Changelog
             * @description 这一版的更新说明，Markdown 原文（包里 `versions/<版本>/CHANGELOG.md`，出包时签名之前放进去）；开发时没有，是空串。
             */
            changelog: string;
        };
        /**
         * AppVersionResponse
         * @description `GET /app/version`（单子 order-stale-page-cache）：服务这边是哪一版。便携版是版本号（`日期-短 sha`，同打包时页面里记下的那一个），开发时是 `dev`。
         */
        AppVersionResponse: {
            /** Version */
            version: string;
        };
        /**
         * AutoRetryNote
         * @description 临时出错自动重试的那一次（`auto_retry`）：第一次失败的那一类（run_errors 的 code）、那一句、等了几秒。
         */
        AutoRetryNote: {
            /** Code */
            code: string;
            /** Message */
            message: string;
            /** Waitseconds */
            waitSeconds: number;
        };
        /**
         * AutoStepAuthorStopped
         * @description 作者点了停止（`POST …/auto-step/stop`，单子 order-be-auto-stop）：这一步停在半路。`reason` 是给人看的一句（`auto_stop.STOPPED_REASON`）。
         *
         *     这一步的 `decisions` 只留停下生效之前已经写进书的那几条；拍了没做的挪进 `dropped`（`why` 是 `auto_stop.STOPPED_WHY`），条目照旧待处理。
         *     替身自己说停是 `stop`，不是这一种。
         */
        AutoStepAuthorStopped: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            kind: "author_stopped";
            /** Reason */
            reason: string;
        };
        /**
         * AutoStepBody
         * @description 替作者走下一步（自动模式，作者 10-21）：目标、这一次自动跑的 id、这一步是第几步（从 1 起）、最多几步（`null` 不限）、开跑那一刻选择器上的
         *     模型（同 `forwardedProps.agentChoice`，`null` / 不带读设置）。对话里说过什么、还待处理什么，后端自己从协作记录里读。
         *
         *     `needsAuthor`（可不带，H1 跟进单）：这一刻这条对话待处理的提议里，前端判成「要作者自己定」的那几条（`AutoStepNeedsAuthor`）。这不是协作记录里有的
         *     东西，是前端对「此刻能不能照原样采纳」的判断（同 `decisions/{call_id}` 那一笔带 `code`）：后端自己判不了的那几类，替身拍板之前就知道要留给作者。
         *     怎么并进简报见 `auto_step.pending_proposals`；合同 `contracts/no-overwrite.json` 的 `autoStep.needsAuthor`。
         */
        AutoStepBody: {
            /** Goal */
            goal: string;
            /** Runid */
            runId: string;
            /** Step */
            step: number;
            /** Maxsteps */
            maxSteps?: number | null;
            /** Agentchoice */
            agentChoice?: {
                [key: string]: unknown;
            } | null;
            /**
             * Needsauthor
             * @description 这一刻前端判成「要作者自己定」的那几条待处理提议：替作者按的那只手会挡下、报 needs_author 的都算。只能加标、不能去标：后端自己判成要作者定的，不带也照旧；不在这条对话待处理清单里的 id 不认。
             */
            needsAuthor?: components["schemas"]["AutoStepNeedsAuthor"][] | null;
        };
        /**
         * AutoStepDecision
         * @description 替身拍板的一条（全部 69 类收官，order-adopt-b6）：
         *
         *     采纳全部由后端在回包之前直接做（`adopt.adopt_items(by="auto")`），结局在 `result`，前端照 `result` 把书接进来；
         *     `result` 是 `null` 的仅为放弃（`decision == "reject"`），由前端调 `rejectForAi`。记进对话的那一份不带 `result`。
         */
        AutoStepDecision: {
            /** Itemid */
            itemId: string;
            /**
             * Decision
             * @enum {string}
             */
            decision: "adopt" | "reject";
            /** @description 后端已经做了的那一条采纳的结局（同 POST /change-items/adopt 的一条）；null = 放弃（由前端走 rejectForAi）。 */
            result?: components["schemas"]["AdoptResult"] | null;
        };
        /**
         * AutoStepDropped
         * @description 替身拍了、后端滤掉的一条：不在这条对话的待处理清单里、锁着、拍板不认识、拍了两次。`why` 是给人看的一句。
         */
        AutoStepDropped: {
            /** Itemid */
            itemId: string;
            /** Why */
            why: string;
        };
        /**
         * AutoStepError
         * @description 替身那一次调用出错：`code` / `message` 同「出错说人话」那几类（`run_errors`，认不出的两格都是 `null`），`detail` 是打过码的原文。
         */
        AutoStepError: {
            /** Code */
            code: string | null;
            /** Message */
            message: string | null;
            /** Detail */
            detail: string;
        };
        /**
         * AutoStepFailure
         * @description 替身那一次调用出错（502）：`error` 恒为 `auto_step_failed`，其余同 `AutoStepError`；`autoRetried`：失败之前已经自动重试过一次（`auto_retry`）。
         *     前端停下、把这一句摆出来。
         */
        AutoStepFailure: {
            /**
             * Error
             * @constant
             */
            error: "auto_step_failed";
            /** Code */
            code: string | null;
            /** Message */
            message: string | null;
            /** Detail */
            detail: string;
            /** Autoretried */
            autoRetried: boolean;
        };
        /**
         * AutoStepNeedsAuthor
         * @description 前端这一刻判成「要作者自己定」的一条：替作者按的那只手会挡下、报 `needs_author` 的（原文已变、挪了会让在场区间颠倒、会清掉作者填的值）。
         *     `why` 是卡上那一句，替身说给作者时说得出是哪一处。
         */
        AutoStepNeedsAuthor: {
            /** Itemid */
            itemId: string;
            /** Why */
            why: string;
        };
        /**
         * AutoStepResponse
         * @description `POST /agent/threads/{thread_id}/auto-step` 的回包：替身这一步拍板了什么、滤掉了什么、下一步。
         */
        AutoStepResponse: {
            /** Runid */
            runId: string;
            /** Step */
            step: number;
            /** Decisions */
            decisions: components["schemas"]["AutoStepDecision"][];
            /** Dropped */
            dropped: components["schemas"]["AutoStepDropped"][];
            /** Next */
            next: components["schemas"]["AutoStepSay"] | components["schemas"]["AutoStepStop"] | components["schemas"]["AutoStepAuthorStopped"];
            autoRetry: components["schemas"]["AutoRetryNote"] | null;
        };
        /**
         * AutoStepSay
         * @description 接下来作者说这一句：前端照作者发话那样发一轮（带 `forwardedProps.auto`），`chosenDirectionId` 不是 `null` 的照点方向那样带上。
         */
        AutoStepSay: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            kind: "say";
            /** Text */
            text: string;
            /** Chosendirectionid */
            chosenDirectionId: string | null;
        };
        /**
         * AutoStepStop
         * @description 替身说停：做完了、连着没进展、要作者本人拿主意，或者没说话（「替身没说话」）。
         */
        AutoStepStop: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            kind: "stop";
            /** Reason */
            reason: string;
        };
        /**
         * AutoStepStopBody
         * @description 作者点了停止（单子 order-be-auto-stop）：停的是哪一次全自动（同 `auto-step` 体里的 `runId`）。
         */
        AutoStepStopBody: {
            /** Runid */
            runId: string;
        };
        /**
         * AutoStepStopResponse
         * @description `POST /agent/threads/{thread_id}/auto-step/stop` 的回包：`stopped` 恒为 `true`；`adopted` 是停下那一刻在后端跑着的那一步停下生效之前
         *     已经写进书的条目 id（按写的先后），没有在跑的是 `[]`。
         */
        AutoStepStopResponse: {
            /**
             * Stopped
             * @constant
             */
            stopped: true;
            /** Adopted */
            adopted: string[];
        };
        /**
         * BackupBook
         * @description 备份文件夹里认得的一本（一个子文件夹）。`title` 是最新那一份里的书名（读不出来是子文件夹名）；`shelf_name` 是书架上认这个子文件夹的那一本
         *     （包名，带后缀），书架上没有是 null。`copies` 新的在前。
         */
        BackupBook: {
            /** Folder */
            folder: string;
            /** Title */
            title: string;
            /** Shelfname */
            shelfName: string | null;
            /** Copies */
            copies: components["schemas"]["BackupCopy"][];
        };
        /**
         * BackupCopy
         * @description 备份文件夹里一本书的一份（书架上「从备份恢复」，RESTORE）：`file` 是文件名（恢复时原样交回），`day` 是文件名上的日子（本地日历，
         *     `YYYY-MM-DD`），`at` 是备份那一刻（zip 的修改时间，UTC，`Z` 结尾），`bytes` 是 zip 多大。
         */
        BackupCopy: {
            /** File */
            file: string;
            /** Day */
            day: string;
            /** At */
            at: string;
            /** Bytes */
            bytes: number;
        };
        /**
         * BackupCopyFacts
         * @description `GET /packages/backups/copy`：那一份里的书名、几卷几章、多少字（字数同书架上那个数）。
         */
        BackupCopyFacts: {
            /** Title */
            title: string;
            /** Volumecount */
            volumeCount: number;
            /** Chaptercount */
            chapterCount: number;
            /** Wordcount */
            wordCount: number;
        };
        /**
         * BackupListResponse
         * @description `GET /packages/backups`：`off` 没设备份文件夹、`missing` 找不到（`detail` 是给作者看的那一句，`books` 是空的）、`ok`。
         */
        BackupListResponse: {
            /**
             * State
             * @enum {string}
             */
            state: "off" | "missing" | "ok";
            /** Detail */
            detail: string | null;
            /** Books */
            books: components["schemas"]["BackupBook"][];
        };
        /** BackupRootBody */
        BackupRootBody: {
            /** Backuproot */
            backupRoot: string;
        };
        /**
         * BackupRootResponse
         * @description 设置「作品文件夹」那一页的「备份文件夹」：作者填的原文、展开以后的绝对路径（没填是空串）、在不在。不替作者建。
         */
        BackupRootResponse: {
            /** Backuproot */
            backupRoot: string;
            /** Effective */
            effective: string;
            /** Exists */
            exists: boolean;
        };
        /**
         * BackupRunItem
         * @description 「立即备份」里的一本：`name` 是包名，`title` 是书架上的书名；没备成时 `reason` 是给作者看的那一句。
         */
        BackupRunItem: {
            /** Name */
            name: string;
            /** Title */
            title: string;
            /** Ok */
            ok: boolean;
            /** Reason */
            reason: string | null;
        };
        /** BackupRunResponse */
        BackupRunResponse: {
            /** Results */
            results: components["schemas"]["BackupRunItem"][];
        };
        /**
         * BackupStatus
         * @description 书架上「上次备份」那一行（`auto_backup.backup_status`）。`off`：没设备份文件夹，不画；`missing`：备份文件夹找不到；
         *     `never`：还没备份过；`done`：`at` 是上一份的时间（UTC，`Z` 结尾）。只看备份文件夹，不碰书。
         *     最近一次没备成（BACKUP2 第 5 条）：`failure` 是给作者看的原因（同「立即备份」里那几句），`failedAt` 是那一刻；之后备成了两格都是空的。
         */
        BackupStatus: {
            /**
             * State
             * @enum {string}
             */
            state: "off" | "missing" | "never" | "done";
            /** At */
            at: string | null;
            /** Failure */
            failure?: string | null;
            /** Failedat */
            failedAt?: string | null;
        };
        /**
         * BatchDeletionImpactResponse
         * @description `POST /deletions/impact`：按类合起来的数（只列勾了的那几类，先后同删的先后），外加批里已经不在的那几样。
         */
        BatchDeletionImpactResponse: {
            /** Sections */
            sections: components["schemas"]["BatchDeletionImpactSection"][];
            /** Missing */
            missing: components["schemas"]["BatchDeletionRef"][];
        };
        /**
         * BatchDeletionImpactSection
         * @description 影响面里的一类：勾了几样（`count`），连带动到什么（`impact`，键同那一类单个删除的影响框；这一批已经带走的不再算，每样只数一次）。
         */
        BatchDeletionImpactSection: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "storyLine" | "planNode" | "chapter" | "timePoint" | "relation" | "concept" | "material";
            /** Count */
            count: number;
            /** Impact */
            impact: {
                [key: string]: number;
            };
        };
        /**
         * BatchDeletionRef
         * @description 批量删除里的一样：哪一类、哪一个。
         */
        BatchDeletionRef: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "storyLine" | "planNode" | "chapter" | "timePoint" | "relation" | "concept" | "material";
            /** Id */
            id: string;
        };
        /**
         * BatchDeletionResponse
         * @description `POST /deletions`：一个事务删了一批。`deleted`：每一类删掉的全部 id（这一样连同它连带删掉的，同单个删除回包的 deleted）；`cleared`：引用被清空 /
         *     跟着删掉的那几样（同单个删除回包的 cleared，按键合起来）；`skipped`：被同一批前面那一样连带删掉、没单另记的那几样。
         */
        BatchDeletionResponse: {
            /** Revision */
            revision: number;
            /** Batchid */
            batchId: string;
            /** Deleted */
            deleted: {
                [key: string]: string[];
            };
            /** Cleared */
            cleared: {
                [key: string]: string[];
            };
            /** Skipped */
            skipped: components["schemas"]["BatchDeletionRef"][];
        };
        /**
         * BatchDeletionRestoreResponse
         * @description `POST /deletions/{batchId}/restore`：整批放回（倒着逐块、一个事务）。
         */
        BatchDeletionRestoreResponse: {
            /** Revision */
            revision: number;
            /** Batchid */
            batchId: string;
            /**
             * Restored
             * @description 放回的每一块，照放的先后（倒着）。
             */
            restored: components["schemas"]["BatchDeletionRestored"][];
        };
        /** BatchDeletionRestored */
        BatchDeletionRestored: {
            /**
             * Kind
             * @description 放回的那一块是哪一种删除（墓碑的种类，如 chapterRemove）。
             */
            kind: string;
            /** Id */
            id: string;
        };
        /** Beat */
        Beat: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            range: components["schemas"]["BeatTextRange"] | null;
            /** Color */
            color: string;
            /** Tailfollowing */
            tailFollowing: boolean;
        };
        /**
         * BeatBase
         * @description 节拍改之前的名字 / 颜色 / 末尾跟着；范围不收底稿（整组那几笔归第 5 批）。
         */
        BeatBase: {
            /** Title */
            title?: string | null;
            /** Color */
            color?: string | null;
            /** Tailfollowing */
            tailFollowing?: boolean | null;
        };
        /** BeatBody */
        BeatBody: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Range */
            range?: {
                [key: string]: number;
            } | null;
            /**
             * Color
             * @default #64748b
             */
            color: string;
            /**
             * Tailfollowing
             * @default false
             */
            tailFollowing: boolean;
        };
        /** BeatDeletionResponse */
        BeatDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** BeatMergeBody */
        BeatMergeBody: {
            /** Beatids */
            beatIds: string[];
            /** Keepbeatid */
            keepBeatId: string;
        };
        /** BeatOrder */
        BeatOrder: {
            /** Beatids */
            beatIds: string[];
        };
        /** BeatPatch */
        BeatPatch: {
            /** Title */
            title?: string | null;
            /** Range */
            range?: {
                [key: string]: number;
            } | null;
            /** Color */
            color?: string | null;
            /** Tailfollowing */
            tailFollowing?: boolean | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["BeatBase"] | null;
        };
        /** BeatRangeUpdate */
        BeatRangeUpdate: {
            /** Beatid */
            beatId: string;
            /** Range */
            range?: {
                [key: string]: number;
            } | null;
        };
        /** BeatRanges */
        BeatRanges: {
            /** Ranges */
            ranges: components["schemas"]["BeatRangeUpdate"][];
        };
        /** BeatRow */
        BeatRow: {
            /** Id */
            id: string;
            /** Chapterid */
            chapterId: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Rangestart */
            rangeStart: number | null;
            /** Rangeend */
            rangeEnd: number | null;
            /** Color */
            color: string;
            /** Tailfollowing */
            tailFollowing: boolean;
        };
        /** BeatSplitBody */
        BeatSplitBody: {
            /** Newbeatid */
            newBeatId: string;
            /** Offset */
            offset: number;
            /** Newtitle */
            newTitle: string;
        };
        /** BeatStructure */
        BeatStructure: {
            /** Chapterid */
            chapterId: string;
            /** Beats */
            beats: components["schemas"]["BeatRow"][];
            /** Textrefs */
            textRefs: components["schemas"]["TextRefRow"][];
        };
        /** BeatStructureChange */
        BeatStructureChange: {
            /** Revision */
            revision: number;
            before: components["schemas"]["BeatStructure"];
            after: components["schemas"]["BeatStructure"];
        };
        /** BeatTextRange */
        BeatTextRange: {
            /** Start */
            start: number;
            /** End */
            end: number;
        };
        /**
         * BookMap
         * @description `GET /organizer/map`：各段按书序；整份（每段一行「第 a–b 章 · 卷名：摘要」）不超过 `maxChars` 字，`omitted` 是放不下省掉的段数。
         */
        BookMap: {
            /** Segments */
            segments: components["schemas"]["MapSegment"][];
            /** Done */
            done: number;
            /** Stale */
            stale: number;
            /** Pending */
            pending: number;
            /** Total */
            total: number;
            /** Omitted */
            omitted: number;
            /** Totalchars */
            totalChars: number;
            /** Maxchars */
            maxChars: number;
            /** Progress */
            progress: string;
        };
        /** BookReplaceBody */
        BookReplaceBody: {
            /**
             * Find
             * @description 要找的字（纯子串，不认正则）
             */
            find: string;
            /**
             * Replace
             * @description 换成什么（可以是空串：删掉）
             */
            replace: string;
            /**
             * Casesensitive
             * @description 区分大小写；不区分时逐字比
             */
            caseSensitive: boolean;
            /**
             * Parts
             * @description 勾了哪几类（八类，见合同 parts）
             */
            parts: ("text" | "chapterTitle" | "chapterOutline" | "volume" | "planNode" | "concept" | "relation" | "material")[];
            /**
             * Revision
             * @description 预览回包里的 revision；书在那之后变过 → 409 book_changed
             */
            revision: number;
            /**
             * Excluded
             * @description 作者取消勾的那几行的 key（没锁的）
             */
            excluded: string[];
            /**
             * Lockedincluded
             * @description 锁着、作者勾上的那几行的 key；锁着的不在这里就不换
             */
            lockedIncluded: string[];
        };
        /**
         * BookReplaceMissing
         * @description 撤回时认不得这个 replaceId（`POST /book-replace/{replace_id}/undo` 的 404），或已经撤回过（409）。
         */
        BookReplaceMissing: {
            /**
             * Error
             * @enum {string}
             */
            error: "replace_not_found" | "already_undone";
            /** Detail */
            detail: string;
        };
        /** BookReplacePreview */
        BookReplacePreview: {
            /** Revision */
            revision: number;
            /** Rows */
            rows: components["schemas"]["ReplaceRow"][];
            /** Choicehits */
            choiceHits: components["schemas"]["ChoiceHit"][];
            /** Counts */
            counts: {
                [key: string]: number;
            };
        };
        /** BookReplaceQuery */
        BookReplaceQuery: {
            /**
             * Find
             * @description 要找的字（纯子串，不认正则）
             */
            find: string;
            /**
             * Replace
             * @description 换成什么（可以是空串：删掉）
             */
            replace: string;
            /**
             * Casesensitive
             * @description 区分大小写；不区分时逐字比
             */
            caseSensitive: boolean;
            /**
             * Parts
             * @description 勾了哪几类（八类，见合同 parts）
             */
            parts: ("text" | "chapterTitle" | "chapterOutline" | "volume" | "planNode" | "concept" | "relation" | "material")[];
        };
        /** BookReplaceResult */
        BookReplaceResult: {
            /** Revision */
            revision: number;
            /** Replaceid */
            replaceId: string;
            /** Beforeversionid */
            beforeVersionId: string;
            /** Counts */
            counts: {
                [key: string]: number;
            };
            /** Rows */
            rows: number;
        };
        /**
         * BookReplaceStale
         * @description 预览之后书变过（`POST /book-replace` 的 409）：书一格不动，前端重新预览。
         */
        BookReplaceStale: {
            /**
             * Error
             * @constant
             */
            error: "book_changed";
            /** Detail */
            detail: string;
            /** Revision */
            revision: number;
        };
        /** BookReplaceUndone */
        BookReplaceUndone: {
            /** Revision */
            revision: number;
            /** Restored */
            restored: number;
            /** Alreadymodified */
            alreadyModified: components["schemas"]["ReplaceRowRef"][];
        };
        /** CandidateVersion */
        CandidateVersion: {
            /** Id */
            id: string;
            /** Label */
            label: string;
            /** Text */
            text: string;
        };
        /** CardCategories */
        CardCategories: {
            /** Cardcategories */
            cardCategories: components["schemas"]["CardCategory"][];
        };
        /**
         * CardCategory
         * @description 分类清单里的一个分类。卡上的分类存的是名字（`Concept.type` / `Relation.type`），和这里的 `name` 对得上。
         */
        CardCategory: {
            /** Id */
            id: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "concept" | "relation";
            /** Name */
            name: string;
            /**
             * Template
             * @description 正文模板：新建这一类的卡、换成这一类时按规矩套进卡的正文；空串 = 没有模板。
             */
            template: string;
            /** Position */
            position: number;
            /**
             * Description
             * @description 分类描述：这一类卡记什么、怎么写（C2）；空串 = 没写。
             */
            description: string;
            /**
             * Fields
             * @description 这一类卡的字段表（C2），有先后。
             */
            fields: components["schemas"]["FieldDef"][];
        };
        /** CardCategoryBase */
        CardCategoryBase: {
            /** Name */
            name?: string | null;
            /** Template */
            template?: string | null;
            /** Description */
            description?: string | null;
        };
        /** CardCategoryCreate */
        CardCategoryCreate: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "concept" | "relation";
            /** Name */
            name: string;
            /**
             * Template
             * @default
             */
            template: string;
            /** Description */
            description?: string | null;
            /** Fields */
            fields?: components["schemas"]["FieldDefBody"][] | null;
            /** Id */
            id?: string | null;
        };
        /** CardCategoryCreated */
        CardCategoryCreated: {
            /** Revision */
            revision: number;
            /** Id */
            id: string;
        };
        /**
         * CardCategoryDeleteImpact
         * @description 删这个分类会怎样（删分类确认框用，EXP-BATCH3 单 11 · T9，`contracts/field-drop.json` 的 `categoryDelete`）。只数现在用着这个分类的卡。
         */
        CardCategoryDeleteImpact: {
            /**
             * Cards
             * @description 会变成未分类的卡有几张。
             */
            cards: number;
            /**
             * Valuecards
             * @description 其中卡上填着这个分类字段值的有几张（各时间点的历史一起算）。
             */
            valueCards: number;
            /**
             * Valuecells
             * @description 一共几格值会一起清掉：一张卡一个字段算一格。
             */
            valueCells: number;
            /**
             * Fields
             * @description 逐个列有值的字段、各几张；没有值是 []。
             */
            fields: components["schemas"]["FieldImpactField"][];
        };
        /** CardCategoryDeleted */
        CardCategoryDeleted: {
            /** Revision */
            revision: number;
            /**
             * Cleared
             * @description 变成未分类的卡有几张。
             */
            cleared: number;
            /**
             * Tombstoneid
             * @description 带 ?tombstone=1 删的：这一笔的墓碑（拿回走 POST /tombstones/{id}/restore）；不带是空。
             */
            tombstoneId?: string | null;
        };
        /** CardCategoryFieldsBody */
        CardCategoryFieldsBody: {
            /** Fields */
            fields: components["schemas"]["FieldDefBody"][];
        };
        /**
         * CardCategoryFieldsImpact
         * @description 把分类的字段表换成给的那一份，会清掉哪些值（确认框用）。只列有值的字段 / 选项。
         */
        CardCategoryFieldsImpact: {
            /**
             * Cards
             * @description 会被清掉值的卡一共几张（连各时间点的历史一起算，同一张卡几格都要清只算一张）。
             */
            cards: number;
            /** Fields */
            fields: components["schemas"]["FieldImpactField"][];
            /** Options */
            options: components["schemas"]["FieldImpactOption"][];
        };
        /** CardCategoryOrder */
        CardCategoryOrder: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "concept" | "relation";
            /** Ids */
            ids: string[];
        };
        /** CardCategoryPatch */
        CardCategoryPatch: {
            /** Name */
            name?: string | null;
            /** Template */
            template?: string | null;
            /** Description */
            description?: string | null;
            /** Fields */
            fields?: components["schemas"]["FieldDefBody"][] | null;
            /** Dropvalues */
            dropValues?: boolean | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。字段表不收底稿。 */
            base?: components["schemas"]["CardCategoryBase"] | null;
        };
        /** CardExistenceBase */
        CardExistenceBase: {
            /** Existsfrom */
            existsFrom?: string | null;
            /** Existsuntil */
            existsUntil?: string | null;
        };
        /** CardExistenceImpact */
        CardExistenceImpact: {
            /**
             * Snapshotsoutsiderange
             * @description Number of card snapshots that would become inactive outside the proposed existence range.
             */
            snapshotsOutsideRange: number;
        };
        /**
         * CardExistenceInvertedRefusal
         * @description `PUT /time-nodes/{node_id}/location` 的 409：会颠倒的卡没被 `confirmInverted` 全盖住，书不动。`detail` 是给作者看的那一句。
         */
        CardExistenceInvertedRefusal: {
            /**
             * Error
             * @constant
             */
            error: "card_existence_inverts";
            /** Detail */
            detail: string;
            /** Cards */
            cards: components["schemas"]["InvertedCard"][];
        };
        /** CardExistencePatch */
        CardExistencePatch: {
            /** Existsfrom */
            existsFrom?: string | null;
            /** Existsuntil */
            existsUntil?: string | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["CardExistenceBase"] | null;
        };
        /** CardFieldValuesBase */
        CardFieldValuesBase: {
            /** Values */
            values?: {
                [key: string]: string | string[] | null;
            };
            /** Unset */
            unset?: string[];
        };
        /**
         * CardFieldValuesBody
         * @description 从某一刻起改卡上的几格（C2）：`timePointId` 空 = 最初那一份；`unset` 撤掉那一刻自己的几格（回到接着用前面的值）。
         */
        CardFieldValuesBody: {
            /** Timepointid */
            timePointId?: string | null;
            /** Values */
            values: {
                [key: string]: string | string[] | null;
            };
            /** Unset */
            unset?: string[] | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。`values` 是那一刻原来有自己那一格的（值可以是空的），`unset` 是那一刻原来没有自己那一格的。 */
            base?: components["schemas"]["CardFieldValuesBase"] | null;
        };
        /** CardTextBase */
        CardTextBase: {
            /** Text */
            text: string | null;
        };
        /** CardTextBody */
        CardTextBody: {
            /** Timepointid */
            timePointId?: string | null;
            /** Text */
            text: string;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["CardTextBase"] | null;
        };
        /**
         * CardTextTargetMissing
         * @description `PUT /cards/{kind}/{card_id}/text` 的 404（EXP-BATCH8 单 26 · R6）：`not_found` 是卡不在；`time_point_not_found` 是卡在、`timePointId`
         *     那个时间点书里已经没有了（先查卡，两样都不在时说卡不在）。时间点在、但是个文件夹的不是 404，是 422 `constraint_violated`。
         */
        CardTextTargetMissing: {
            /**
             * Error
             * @enum {string}
             */
            error: "not_found" | "time_point_not_found";
            /** Detail */
            detail: string;
        };
        /** CascadeDeletionResponse */
        CascadeDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            cleared: components["schemas"]["Cleared"];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** ChangeItemView */
        ChangeItemView: {
            /** Id */
            id: string;
            /** Setid */
            setId: string;
            /** Position */
            position: number;
            /** Kind */
            kind: string;
            /** Target */
            target: {
                [key: string]: unknown;
            };
            /** Payload */
            payload: {
                [key: string]: unknown;
            };
            /** Rationale */
            rationale: string;
            /** Base */
            base: {
                [key: string]: unknown;
            };
            /** Variantgroup */
            variantGroup: string;
            /** Variantindex */
            variantIndex: number;
            /** Editedbyauthor */
            editedByAuthor: boolean;
            /** Originalpayload */
            originalPayload?: {
                [key: string]: unknown;
            } | null;
            /**
             * Status
             * @enum {string}
             */
            status: "pending" | "adopted" | "rejected" | "superseded" | "stale" | "reverted";
            /** Application */
            application?: {
                [key: string]: unknown;
            } | null;
            /** Adoptedat */
            adoptedAt?: string | null;
            /** Revertedat */
            revertedAt?: string | null;
            /** Outcomenote */
            outcomeNote?: string | null;
            /** Derivedfromitemid */
            derivedFromItemId?: string | null;
            /** Versionrootid */
            versionRootId: string;
            /** Versionnumber */
            versionNumber: number;
        };
        /** ChangePayloadBody */
        ChangePayloadBody: {
            /** Payload */
            payload: {
                [key: string]: unknown;
            };
        };
        /** ChangeSetView */
        ChangeSetView: {
            /** Id */
            id: string;
            /** Threadid */
            threadId: string;
            /** Roundid */
            roundId: string;
            /** Createdat */
            createdAt: string;
            /**
             * Status
             * @enum {string}
             */
            status: "pending" | "adopted" | "rejected" | "superseded" | "stale" | "reverted";
            /** Deleted */
            deleted?: boolean | null;
            /** Items */
            items?: components["schemas"]["ListedChangeItem"][] | null;
        };
        /** ChangeStatusBody */
        ChangeStatusBody: {
            /**
             * Status
             * @enum {string}
             */
            status: "pending" | "adopted" | "rejected" | "superseded" | "stale" | "reverted";
            /** Application */
            application?: {
                [key: string]: unknown;
            } | null;
            /** Outcomenote */
            outcomeNote?: string | null;
        };
        /** Chapter */
        Chapter: {
            /** Id */
            id: string;
            /** Volumeid */
            volumeId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Outline */
            outline: string;
            /** Wordcount */
            wordCount: number;
            /** Version */
            version: number;
            /** Timepointid */
            timePointId: string | null;
            /**
             * Status
             * @enum {string}
             */
            status: "draft" | "final" | "published";
            /** Beats */
            beats: components["schemas"]["Beat"][];
            /** Text */
            text: string;
        };
        /** ChapterCascadeDeletionResponse */
        ChapterCascadeDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            cleared: components["schemas"]["ChapterCleared"];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** ChapterCleared */
        ChapterCleared: {
            /** Textrefs */
            textRefs: string[];
            /** Beats */
            beats: string[];
        };
        /** ChapterCreate */
        ChapterCreate: {
            /** Id */
            id: string;
            /** Volumeid */
            volumeId?: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Text */
            text?: string | null;
            /** Outline */
            outline?: string | null;
        };
        /** ChapterDeleteImpact */
        ChapterDeleteImpact: {
            /** Textrefs */
            textRefs: number;
            /** Plannodes */
            planNodes: number;
            /** Beats */
            beats: number;
            /** Threads */
            threads: number;
        };
        /** ChapterHistoryDetail */
        ChapterHistoryDetail: {
            /** Versionid */
            versionId: string;
            /** Createdat */
            createdAt: string;
            /** Label */
            label: string;
            /**
             * Source
             * @description manual / before-apply / before-import / before-restore / before-revert / session / before-auto / before-delete / hourly；更新的版本写下的别的种类也照样列出来。
             */
            source: string;
            /**
             * Presence
             * @enum {string}
             */
            presence: "present" | "absent";
            /** Title */
            title: string | null;
            /** Length */
            length: number | null;
            /** Readable */
            readable: boolean;
            /** Text */
            text: string | null;
        };
        /** ChapterHistoryEntry */
        ChapterHistoryEntry: {
            /** Versionid */
            versionId: string;
            /** Createdat */
            createdAt: string;
            /** Label */
            label: string;
            /**
             * Source
             * @description manual / before-apply / before-import / before-restore / before-revert / session / before-auto / before-delete / hourly；更新的版本写下的别的种类也照样列出来。
             */
            source: string;
            /**
             * Presence
             * @enum {string}
             */
            presence: "present" | "absent";
            /** Title */
            title: string | null;
            /** Length */
            length: number | null;
            /** Readable */
            readable: boolean;
        };
        /** ChapterLocation */
        ChapterLocation: {
            /** Volumeid */
            volumeId: string | null;
            /** Orderedsiblingids */
            orderedSiblingIds: string[];
        };
        /** ChapterMergeBody */
        ChapterMergeBody: {
            /** Chapterids */
            chapterIds: string[];
            /** Keepchapterid */
            keepChapterId: string;
        };
        /**
         * ChapterPairStructure
         * @description 「拆分内容并入下一章」那一下的前后（作者 11-12 拆章重做，`manuscript_structure.capture_chapter_pair`）：这一章、全书顺序的下一章（可以不在
         *     同一卷，每章带着自己的卷和位置），两章的节拍（先这一章、再下一章，各按先后），碰到两章任一章的对应正文。没有 `siblings`：这一下不增删章、不挪章。
         */
        ChapterPairStructure: {
            /** Chapters */
            chapters: components["schemas"]["ChapterRow"][];
            /** Beats */
            beats: components["schemas"]["BeatRow"][];
            /** Textrefs */
            textRefs: components["schemas"]["TextRefRow"][];
        };
        /** ChapterPatch */
        ChapterPatch: {
            /** Title */
            title?: string | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["TitleBase"] | null;
        };
        /** ChapterRow */
        ChapterRow: {
            /** Id */
            id: string;
            /** Volumeid */
            volumeId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Text */
            text: string;
            /** Outline */
            outline: string;
            /** Timepointid */
            timePointId: string | null;
        };
        /**
         * ChapterSplitBody
         * @description 拆分内容独立成章。`offset` 只能落在两段之间（前一个字是换行），否则 422 `not_paragraph_start`。拆在一个节拍中间：带了 `newBeatId`
         *     就把那一拍拆成两段（上半留原名，下半「{原名}（续）」用这个 id、跟着去新章）；没带 422 `beat_crosses_offset`（AI 提议拆章那一路不带）。
         */
        ChapterSplitBody: {
            /** Newchapterid */
            newChapterId: string;
            /** Offset */
            offset: number;
            /** Newtitle */
            newTitle: string;
            /** Newbeatid */
            newBeatId?: string | null;
        };
        /**
         * ChapterSplitIntoNextBody
         * @description 拆分内容并入下一章（作者 11-12 拆章重做）：`offset` 之后的正文挪到全书顺序的下一章开头。`offset`、`newBeatId` 的规矩同
         *     `ChapterSplitBody`。
         */
        ChapterSplitIntoNextBody: {
            /** Offset */
            offset: number;
            /** Newbeatid */
            newBeatId?: string | null;
        };
        /**
         * ChapterSplitIntoNextChange
         * @description `POST /chapters/{id}/split-into-next` 的回包；撤销把 `before` / `after` 原样带给 `POST /chapters/structure-undo`（kind `chapterSplitIntoNext`）。
         */
        ChapterSplitIntoNextChange: {
            /** Revision */
            revision: number;
            before: components["schemas"]["ChapterPairStructure"];
            after: components["schemas"]["ChapterPairStructure"];
        };
        /**
         * ChapterSplitIntoNextUndoBody
         * @description 撤销一下「拆分内容并入下一章」：`before` / `after` 原样带那一下回包（`ChapterSplitIntoNextChange`）里的两格。
         */
        ChapterSplitIntoNextUndoBody: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            kind: "chapterSplitIntoNext";
            before: components["schemas"]["ChapterPairStructure"];
            after: components["schemas"]["ChapterPairStructure"];
        };
        /** ChapterStatusItem */
        ChapterStatusItem: {
            /** Chapterid */
            chapterId: string;
            /**
             * Status
             * @enum {string}
             */
            status: "draft" | "final" | "published";
        };
        /**
         * ChapterStatuses
         * @description `PUT /chapters/status`：几章各改成哪一档（草稿 / 定稿 / 已发布，CHAPTERSTATE）。
         */
        ChapterStatuses: {
            /** Statuses */
            statuses: components["schemas"]["ChapterStatusItem"][];
        };
        /** ChapterStructure */
        ChapterStructure: {
            /** Volumeid */
            volumeId: string | null;
            /** Siblings */
            siblings: string[];
            /** Chapters */
            chapters: components["schemas"]["ChapterRow"][];
            /** Beats */
            beats: components["schemas"]["BeatRow"][];
            /** Textrefs */
            textRefs: components["schemas"]["TextRefRow"][];
        };
        /** ChapterStructureChange */
        ChapterStructureChange: {
            /** Revision */
            revision: number;
            before: components["schemas"]["ChapterStructure"];
            after: components["schemas"]["ChapterStructure"];
        };
        /**
         * ChapterStructureUndoBody
         * @description `POST /chapters/structure-undo`（EXP-BATCH10 单 29）：撤回作者自己拆 / 合的那一下。`before` / `after` 原样带拆 / 合那一下回包
         *     （`ChapterStructureChange`）里的两格。
         */
        ChapterStructureUndoBody: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            kind: "chapterSplit" | "chapterMerge";
            before: components["schemas"]["ChapterStructure"];
            after: components["schemas"]["ChapterStructure"];
        };
        /**
         * ChapterStructureUndoResponse
         * @description `POST /chapters/structure-undo`（作者自己拆 / 合 / 并入下一章之后撤销）的回包：新的 revision、还原后的那一份结构（等于 `before`）。拆分内容
         *     独立成章、合并是 `ChapterStructure`，并入下一章是 `ChapterPairStructure`。~~同 AI 采纳的撤回 `RestoreStructureResponse`~~：作者 11-12 拆章重做
         *     加了并入下一章，那一条（AI 采纳的撤回）照旧只回章 / 节拍两种。
         */
        ChapterStructureUndoResponse: {
            /** Revision */
            revision: number;
            /** Restored */
            restored: components["schemas"]["ChapterStructure"] | components["schemas"]["ChapterPairStructure"];
        };
        /**
         * ChapterTakeBackResponse
         * @description 「只拿回这一章」（`take_back.take_back_chapter`）：正文和节拍一趟写回那一份的样子。
         */
        ChapterTakeBackResponse: {
            /** Revision */
            revision: number;
            /**
             * Beforerestoreid
             * @description 拿回之前先存的那一份「还原前」的 id（同整本还原）。
             */
            beforeRestoreId: string;
            /**
             * Unplacedbeatids
             * @description 这一次变成没落位的节拍（拿回之前在正文里有范围、之后没有了）：那一份之后才建、圈的字在那一份里没有了或者那几段那时归别的节拍。按节拍的先后。
             */
            unplacedBeatIds: string[];
        };
        /**
         * ChapterTextBody
         * @description `PUT /chapters/{chapter_id}/text`：存一章正文；`beatRanges` 可选（BEATUNDO，order-be-text-with-ranges）。
         */
        ChapterTextBody: {
            /** Text */
            text: string;
            /**
             * Beatranges
             * @description 这一章全部节拍按新正文的范围（每一项同 PUT /chapters/{chapter_id}/beat-ranges 的 ranges 那一项）。带了就和正文在同一个写事务里写完；按新正文核，越界、重叠、不是恰好这一章的那几个节拍 → 422 invalid_beat_ranges，正文、范围都不动。不带只写正文（照旧）。
             */
            beatRanges?: components["schemas"]["BeatRangeUpdate"][] | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。范围不进底稿。 */
            base?: components["schemas"]["TextBase"] | null;
        };
        /**
         * ChatLines
         * @description 三条线（单 33 第二步 ③，token）：过 `prompt` 对话底下出提示；过 `auto` 一轮说完后台自动压；压的时候留下的尾巴不超过 `control`。
         */
        ChatLines: {
            /** Prompt */
            prompt: number;
            /** Auto */
            auto: number;
            /** Control */
            control: number;
        };
        /**
         * ChoiceHit
         * @description 单选 / 多选那一格的选项文字里命中了（存的是选项 id，不换，只报数）。
         */
        ChoiceHit: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "chapter" | "volume" | "planNode" | "concept" | "relation" | "material";
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Slotid */
            slotId: string;
            /** Slotname */
            slotName: string;
            /** Timepointid */
            timePointId: string | null;
            /** Count */
            count: number;
        };
        /** Cleared */
        Cleared: {
            /** Plannodes */
            planNodes: string[];
            /** Textrefs */
            textRefs: string[];
            /** Chapters */
            chapters: string[];
            /**
             * Cards
             * @description Card identifiers encoded as kind:id because this field combines concepts and relations.
             */
            cards: string[];
        };
        /**
         * CollabDeleteResponse
         * @description 删一轮 / 删整条对话（`DELETE /agent/threads/{id}`、`…/rounds/{round_id}`）：删了几轮、几条提议。
         */
        CollabDeleteResponse: {
            /** Deletedrounds */
            deletedRounds: number;
            /** Deleteditems */
            deletedItems: number;
        };
        /**
         * CompactionAttempt
         * @description 最近一次试压的结果（单 33 第二步：不换的那几种前端提示里说一句 `detail`）。
         */
        CompactionAttempt: {
            /**
             * Outcome
             * @description replaced 换上了 / nothing 没什么可压 / not_shorter 没明显变短 / mismatch 条号章名对不上书 / failed 生成失败或超时 / interrupted 压的时候作者又发了一句（或一直在回答）。
             * @enum {string}
             */
            outcome: "replaced" | "nothing" | "not_shorter" | "mismatch" | "failed" | "interrupted";
            /**
             * Reason
             * @enum {string}
             */
            reason: "auto" | "manual" | "too_long";
            /**
             * Detail
             * @description 给作者看的那一句；replaced 是 null。
             */
            detail: string | null;
            /** At */
            at: string;
        };
        /**
         * CompactionRefusal
         * @description 压缩 / 撤回压缩不行（409，单 33 第二步）：`round_running` 这条对话还在回答；`not_compressed` 现在没有压缩可撤回。
         */
        CompactionRefusal: {
            /**
             * Error
             * @enum {string}
             */
            error: "round_running" | "not_compressed";
            /** Detail */
            detail: string;
        };
        /** CompactionStarted */
        CompactionStarted: {
            /**
             * Status
             * @description started 开压了；running 已经在压（不另起）。
             * @enum {string}
             */
            status: "started" | "running";
        };
        /** CompactionState */
        CompactionState: {
            /**
             * Running
             * @description 这条对话现在在不在压（后台那一个）。正在压时「压缩」灰着；全自动在两步之间等它。
             */
            running: boolean;
            /** @description 正在用的那一份；没压过、撤回了、作废了是 null。 */
            active: components["schemas"]["ActiveSummary"] | null;
            /** @description 最近一次试的结果；没试过是 null。 */
            last: components["schemas"]["CompactionAttempt"] | null;
        };
        /** CompactionUndone */
        CompactionUndone: {
            /** Undone */
            undone: boolean;
        };
        /** Concept */
        Concept: {
            /** Description */
            description: string;
            /** Snapshots */
            snapshots: {
                [key: string]: string;
            };
            /** Existsfrom */
            existsFrom: string | null;
            /** Existsuntil */
            existsUntil: string | null;
            /**
             * Fieldvalues
             * @description 卡上的字段值（C2）：字段 id → {时间点 id → 值}，空串键是「最初那一份」。按某一刻读，每个字段各自取那一刻之前（含）最近的一次。
             */
            fieldValues: {
                [key: string]: {
                    [key: string]: string | string[] | null;
                };
            };
            /** Id */
            id: string;
            /** Title */
            title: string;
            /**
             * Type
             * @description 分类名（卡上的小标签）；空串 = 未分类。
             */
            type: string;
            /**
             * Aliases
             * @default []
             */
            aliases: string[];
        };
        /** ConceptBase */
        ConceptBase: {
            /** Title */
            title?: string | null;
            /** Type */
            type?: string | null;
            /** Aliases */
            aliases?: string[] | null;
        };
        /** ConceptCreate */
        ConceptCreate: {
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Type */
            type: string;
            /**
             * Description
             * @default
             */
            description: string;
            /** Fieldvalues */
            fieldValues?: {
                [key: string]: string | string[] | null;
            } | null;
        };
        /** ConceptDeleteImpact */
        ConceptDeleteImpact: {
            /** Relations */
            relations: number;
        };
        /**
         * ConceptDeletionResponse
         * @description 删概念卡：带 `?tombstone=1`（采纳「概念删除」，E 单）才有墓碑 id，撤回照它把这张卡连同连带删掉的关系卡整套放回。
         */
        ConceptDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** ConceptPatch */
        ConceptPatch: {
            /** Title */
            title?: string | null;
            /** Type */
            type?: string | null;
            /** Aliases */
            aliases?: string[] | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["ConceptBase"] | null;
        };
        /** ContextItem */
        ContextItem: {
            /** Id */
            id: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "focus" | "neighbor" | "retrieval" | "setting" | "material" | "plan";
            /** Title */
            title: string;
            /** Excerpt */
            excerpt: string;
            /** Included */
            included: boolean;
        };
        /**
         * ContextWindowBody
         * @description `PUT /settings/provider/profiles/{profile_id}/context-window`（单 33 第一步 ②）：这一档里哪个模型（同 `enabledModels` 里那一个名字），
         *     能接多长（token）；`null` 清掉。
         */
        ContextWindowBody: {
            /** Model */
            model: string;
            /** Tokens */
            tokens: number | null;
        };
        /**
         * DataExportPrepared
         * @description 数据迁移导出第一步（打包）回的编号：拿它去 `GET /data-migration/export/{token}` 取那份做好的 zip（保留两分钟，重复取都是同一份）。
         */
        DataExportPrepared: {
            /** Token */
            token: string;
        };
        /**
         * DataImportBook
         * @description 数据迁移导入摘要里的一本书。``replaces``：这边作品文件夹里有同名的，导入会换掉它。
         */
        DataImportBook: {
            /** Name */
            name: string;
            /** Title */
            title: string;
            /** Replaces */
            replaces: boolean;
        };
        /** DataImportCancelled */
        DataImportCancelled: {
            /** Cancelled */
            cancelled: boolean;
        };
        /** DataImportSkill */
        DataImportSkill: {
            /** Name */
            name: string;
            /** Replaces */
            replaces: boolean;
        };
        /**
         * DataImportSummary
         * @description 数据迁移导入第一步（选文件）回的摘要：作者看过、点「导入」才动手（`backend/data_migration.py`）。
         */
        DataImportSummary: {
            /** Token */
            token: string;
            /**
             * Source
             * @enum {string}
             */
            source: "export" | "dataFolder";
            /** Appversion */
            appVersion: string | null;
            /** Books */
            books: components["schemas"]["DataImportBook"][];
            /** Hassettings */
            hasSettings: boolean;
            /** Profilecount */
            profileCount: number;
            /** Skills */
            skills: components["schemas"]["DataImportSkill"][];
            /** Warnings */
            warnings: string[];
        };
        /**
         * DataImported
         * @description 数据迁移导入做完：导入了几本书、导入前的备份存在哪（完整路径）、开着的书关掉之后的代次。
         */
        DataImported: {
            /** Books */
            books: number;
            /** Backup */
            backup: string;
            /** Generation */
            generation: number;
        };
        /**
         * DebugContext
         * @description 第 4 块「上下文」：这一轮的上下文清单（`text` 整份），按抬头分段（`sections`）；这一轮那一段 instructions 里别的几块（`roundParts`：焦点、
         *     前情提要、点名的技能、选定的方向……，旧轮是空的）。
         */
        DebugContext: {
            /** Text */
            text: string;
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
            /** Sections */
            sections: components["schemas"]["DebugNamedBlock"][];
            /** Roundparts */
            roundParts: components["schemas"]["DebugNamedBlock"][];
        };
        /**
         * DebugFirstRequest
         * @description 这一轮第一次请求多大（`round_first_request`）：按字估的整份、其中历史那一截、固定那一截；服务商报的输入 / 输出，没报是 `null`。
         */
        DebugFirstRequest: {
            /** Estimatedtokens */
            estimatedTokens: number;
            /** Historytokens */
            historyTokens: number;
            /** Fixedtokens */
            fixedTokens: number;
            /** Inputtokens */
            inputTokens: number | null;
            /** Outputtokens */
            outputTokens: number | null;
        };
        /**
         * DebugHistory
         * @description 第 5 块「历史」：开场盘点、压缩摘要（没压过是 `null`）单列，重发的前几轮按轮分开。
         */
        DebugHistory: {
            opening: components["schemas"]["DebugSized"] | null;
            summary: components["schemas"]["DebugSummary"] | null;
            /** Rounds */
            rounds: components["schemas"]["DebugHistoryRound"][];
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
        };
        /**
         * DebugHistoryRound
         * @description 重发的历史里的一轮（`roundId` 是 `null` 时分不出轮，整段一块）。
         */
        DebugHistoryRound: {
            /** Roundid */
            roundId: string | null;
            /** Number */
            number: number | null;
            /** Messages */
            messages: components["schemas"]["DebugMessage"][];
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
        };
        /**
         * DebugInfo
         * @description 页面最上面那一行：程序版本（同 `GET /app/version`）、这本书（文件夹名）、协作记录一共几条对话、几轮、其中几轮记下了发出去的那一份。
         */
        DebugInfo: {
            /** Version */
            version: string;
            /** Book */
            book: string;
            /** Threadcount */
            threadCount: number;
            /** Roundcount */
            roundCount: number;
            /** Recordedroundcount */
            recordedRoundCount: number;
        };
        /**
         * DebugMessage
         * @description 一条消息（`kind` 是 request / response）。
         */
        DebugMessage: {
            /** Kind */
            kind: string | null;
            /** Parts */
            parts: components["schemas"]["DebugPart"][];
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
        };
        /**
         * DebugNamedBlock
         * @description 有名字的一块：上下文清单的一段（`id` 如 rule / passage / cast，`other` 是第一个抬头之前的字），或这一轮那一段 instructions 里的一块（focus / recap / forced_skills……）。
         */
        DebugNamedBlock: {
            /** Text */
            text: string;
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
            /** Id */
            id: string;
            /** Title */
            title: string;
        };
        /**
         * DebugOverview
         * @description 第 1 块「概览」：模型、模式、用量、交接写正文、人设改写、自动模式、没说完的、第一次请求多大（各同协作栏那一轮的那一格）。
         */
        DebugOverview: {
            /** Createdat */
            createdAt: string;
            model: components["schemas"]["AgentRoundModel"] | null;
            /** Mode */
            mode: ("readonly" | "review" | "continuous" | "auto") | null;
            usage: components["schemas"]["AgentRoundUsage"] | null;
            writer: components["schemas"]["AgentRoundWriter"] | null;
            persona: components["schemas"]["AgentRoundPersona"] | null;
            auto: components["schemas"]["AgentRoundAuto"] | null;
            /** Ended */
            ended: ("stopped" | "failed") | null;
            firstRequest: components["schemas"]["DebugFirstRequest"] | null;
        };
        /**
         * DebugPart
         * @description 一条消息里的一块（pydantic-ai 的 `part_kind`：user-prompt / text / thinking / tool-call / tool-return / retry-prompt……）。`lead` 是历史第一段
         *     作者那句话前面那一块（开场盘点，压过的接着摘要）。
         */
        DebugPart: {
            /** Kind */
            kind: string;
            /** Content */
            content?: unknown | null;
            /** Toolname */
            toolName?: string | null;
            /** Args */
            args?: unknown | null;
            /** Callid */
            callId?: string | null;
            /** Lead */
            lead?: boolean | null;
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
        };
        /**
         * DebugProposal
         * @description 这一轮提进清单的一条：哪个工具、哪一条（id、种类）、回包那一句。
         */
        DebugProposal: {
            /** Tool */
            tool: string;
            /** Itemid */
            itemId: string | null;
            /** Kind */
            kind: string | null;
            /** Message */
            message: string | null;
        };
        /**
         * DebugRound
         * @description `GET /agent/debug/round?id=…`：一轮发给 AI 的全部内容，分七块。`systemPrompt` / `tools` / `history` 只在 `recorded` 是 recorded 时有，别的是
         *     `null`、`recordNote` 是给作者看的那一句。`raw` 是这一轮整份（存下的各行原样，第 7 块「原始数据」）。
         */
        DebugRound: {
            /** Roundid */
            roundId: string;
            /** Threadid */
            threadId: string;
            /** Number */
            number: number | null;
            /** Deleted */
            deleted: boolean;
            /**
             * Recorded
             * @enum {string}
             */
            recorded: "recorded" | "before" | "not_sent" | "unrecorded";
            /** Recordnote */
            recordNote: string | null;
            overview: components["schemas"]["DebugOverview"];
            systemPrompt: components["schemas"]["DebugSystemPrompt"] | null;
            /** Tools */
            tools: components["schemas"]["DebugTool"][] | null;
            context: components["schemas"]["DebugContext"];
            history: components["schemas"]["DebugHistory"] | null;
            thisRound: components["schemas"]["DebugThisRound"];
            /** Raw */
            raw: {
                [key: string]: unknown;
            };
            titleRequest?: components["schemas"]["DebugTitleRequest"] | null;
        };
        /**
         * DebugRoundRow
         * @description 列表栏里的一轮。`number` 是显示中的第几轮（从 1 数，单删的是 `null`）；`userMessage` 截前 80 字；`compressed` 压进了正在用的那份摘要。
         */
        DebugRoundRow: {
            /** Roundid */
            roundId: string;
            /** Number */
            number: number | null;
            /** Createdat */
            createdAt: string;
            /** Usermessage */
            userMessage: string;
            /** Ended */
            ended: ("stopped" | "failed") | null;
            /** Deleted */
            deleted: boolean;
            /** Compressed */
            compressed: boolean;
            /**
             * Recorded
             * @enum {string}
             */
            recorded: "recorded" | "before" | "not_sent" | "unrecorded";
            /** Recordnote */
            recordNote: string | null;
        };
        /**
         * DebugRounds
         * @description `GET /agent/debug/rounds?thread=…`：一条对话的全部轮次（含已删除的），按先后。
         */
        DebugRounds: {
            /** Threadid */
            threadId: string;
            /**
             * Status
             * @enum {string}
             */
            status: "shown" | "archived" | "deleted";
            /** Rounds */
            rounds: components["schemas"]["DebugRoundRow"][];
        };
        /**
         * DebugSized
         * @description 一块字：原文、字数、按字估的 token（`context_length.estimate_tokens`）。
         */
        DebugSized: {
            /** Text */
            text: string;
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
        };
        /**
         * DebugSummary
         * @description 这一轮发的时候用的那份压缩摘要：压进去的是第几到第几轮、哪几轮；程序写的、模型归纳的两块原文；`sent` 是发出去的那一段（摘要那一行起）。
         */
        DebugSummary: {
            /** Summaryid */
            summaryId: string;
            /** Firstround */
            firstRound: number;
            /** Lastround */
            lastRound: number;
            /** Coveredroundids */
            coveredRoundIds: string[];
            programBlock: components["schemas"]["DebugSized"];
            aiBlock: components["schemas"]["DebugSized"];
            sent: components["schemas"]["DebugSized"] | null;
        };
        /**
         * DebugSystemPrompt
         * @description 第 2 块「系统提示词」：系统提示（`fixed`，按先后）、不随轮变的 instructions（「可用技能」那一段）、这一轮的 instructions，分开列。
         */
        DebugSystemPrompt: {
            /** Fixed */
            fixed: components["schemas"]["DebugSized"][];
            /** Instructions */
            instructions: components["schemas"]["DebugSized"][];
            /** Roundinstructions */
            roundInstructions: components["schemas"]["DebugSized"][];
        };
        /**
         * DebugThisRound
         * @description 第 6 块「这一轮」：作者的话（原话、引用、点名的技能；`request` 是第一次请求里发出去的那一条，旧轮是 `null`），模型每一步按先后（同协作栏的
         *     `segments`：思考、工具调用和回包、回复文字），交接写正文那一块，提了哪几条。
         */
        DebugThisRound: {
            /** Usermessage */
            userMessage: string;
            quote: components["schemas"]["AgentRoundQuote"] | null;
            /** Forcedskills */
            forcedSkills: components["schemas"]["AgentForcedSkill"][];
            /** Request */
            request: components["schemas"]["DebugMessage"][] | null;
            /** Segments */
            segments: components["schemas"]["AgentSegment"][];
            /** Assistanttext */
            assistantText: string;
            writer: components["schemas"]["AgentRoundWriter"] | null;
            /** Proposals */
            proposals: components["schemas"]["DebugProposal"][];
        };
        /**
         * DebugThreads
         * @description `GET /agent/debug/threads`：这本书的全部对话（显示中、已归档、已删除，最近说过的在前，同「协作对话管理」那一份）。
         */
        DebugThreads: {
            info: components["schemas"]["DebugInfo"];
            /** Threads */
            threads: components["schemas"]["ManagedThreadSummary"][];
        };
        /**
         * DebugTitleRequest
         * @description 调试页那一轮下面单独那一段「标题」（作者 11-18，单子 order-ai-thread-title；`collab.round_title`）：这一轮结束以后问 AI 起标题的那一次。
         *
         *     `outcome`：changed 换了 / kept 保持（含「不保持」却给了空标题、清理以后和现在一样）/ failed 没成，`failure` 是 timeout（超时）/ error（服务商报错、
         *     没有能用的模型）/ bad_format（没按格式回），`error` 是照实写的那一句（只在调试页，不上屏）。`previousTitle` 是问的时候的标题（没有是 null），`newTitle`
         *     是这一次以后的标题。`instructions` / `prompt` 是真发出去的那两段（system、user），`response` 是模型交回来的原文（超时、出错是 null）。
         */
        DebugTitleRequest: {
            /**
             * Outcome
             * @enum {string}
             */
            outcome: "changed" | "kept" | "failed";
            /** Failure */
            failure: ("timeout" | "error" | "bad_format") | null;
            /** Error */
            error: string | null;
            /** Previoustitle */
            previousTitle: string | null;
            /** Newtitle */
            newTitle: string | null;
            /** Instructions */
            instructions: string;
            /** Prompt */
            prompt: string;
            /** Response */
            response: string | null;
            usage: components["schemas"]["DebugTitleUsage"];
            /** At */
            at: string;
        };
        /**
         * DebugTitleUsage
         * @description 起标题那一次用了多少（`collab.round_title`）：用的是这一轮作者选的那个模型（`profileName` / `model` 同这一轮 `model` 那一格）；`reasoningEffort` 是
         *     真发出去的那一档——固定最浅的 `low`（CONTROL 11-18），服务商不认、去掉重发的是 `null`。四样 token `null` = 不知道（同 `usage`），`elapsedMs` 是那一次
         *     花了多久（超时的是等满的那么久）。**不算进这一轮的 `usage`**。
         */
        DebugTitleUsage: {
            /** Profilename */
            profileName: string | null;
            /** Model */
            model: string | null;
            /** Reasoningeffort */
            reasoningEffort: string | null;
            /** Inputtokens */
            inputTokens: number | null;
            /** Outputtokens */
            outputTokens: number | null;
            /** Cachereadtokens */
            cacheReadTokens: number | null;
            /** Cachewritetokens */
            cacheWriteTokens: number | null;
            /** Elapsedms */
            elapsedMs: number;
        };
        /**
         * DebugTool
         * @description 第 3 块「工具」的一项：发给模型的名字、说明、参数（JSON Schema 原样），`strict` 发了才有。
         */
        DebugTool: {
            /** Name */
            name: string;
            /** Description */
            description: string;
            /** Parameters */
            parameters: {
                [key: string]: unknown;
            };
            /** Strict */
            strict?: boolean | null;
            /** Chars */
            chars: number;
            /** Tokens */
            tokens: number;
        };
        /** DeleteImpact */
        DeleteImpact: {
            /** Timenodes */
            timeNodes: number;
            /** Plannodes */
            planNodes: number;
            /** Textrefs */
            textRefs: number;
            /** Chapters */
            chapters: number;
            /** Cards */
            cards: number;
        };
        /**
         * DeletionBody
         * @description `POST /deletions`：作者自己多选删除那一批，一个事务全写或全不写。
         */
        DeletionBody: {
            /** Items */
            items: components["schemas"]["DeletionItem"][];
        };
        /**
         * DeletionImpactBody
         * @description `POST /deletions/impact`：要删的那几样，可以混好几类。
         */
        DeletionImpactBody: {
            /** Items */
            items: components["schemas"]["DeletionItem"][];
        };
        /**
         * DeletionItem
         * @description 批量删除里的一样（单子 order-batch-delete-be）：哪一类、哪一个。
         */
        DeletionItem: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "storyLine" | "planNode" | "chapter" | "timePoint" | "relation" | "concept" | "material";
            /** Id */
            id: string;
        };
        /** ExportPart */
        ExportPart: {
            /**
             * Key
             * @description core 正文和设定（必带）/ collab 协作对话（显示中、已归档的）/ deletedCollab 已删除的协作对话 / history 历史版本 / index 索引 / modelSettings 模型设置
             * @enum {string}
             */
            key: "core" | "collab" | "deletedCollab" | "history" | "index" | "modelSettings";
            /**
             * Bytes
             * @description 这一样进包之前多大（字节，没压缩）；协作对话那两样是拿副本真删一遍量的，别的是盘上的文件大小。
             */
            bytes: number;
            /**
             * Required
             * @description 必带（灰着不能取消）：只有 core。
             */
            required: boolean;
            /**
             * Defaultincluded
             * @description 缺省勾不勾（exp 建议：协作对话勾、已删除的不勾、历史勾、索引勾、模型设置不勾）。
             */
            defaultIncluded: boolean;
        };
        /**
         * ExportParts
         * @description 导出前那一问（`GET /packages/export/parts`，单 34）：每一样多大；模型设置那一样另说几个档案、几个带密钥——不回任何一格的内容。
         */
        ExportParts: {
            /** Parts */
            parts: components["schemas"]["ExportPart"][];
            modelSettings: components["schemas"]["ModelSettingsCount"];
        };
        /**
         * FieldDef
         * @description 模板里的一个字段（设定卡分类、故事线共用）。值按 `id` 存，改名不动值；任意值字段 `options` 恒为空表。
         */
        FieldDef: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /**
             * Type
             * @enum {string}
             */
            type: "text" | "single" | "multi";
            /** Options */
            options: components["schemas"]["FieldOption"][];
        };
        /**
         * FieldDefBody
         * @description 模板里的一个字段（C2）：id 前端发（ULID），值按它存；任意值字段 `options` 给空表。别的规矩（名字不空不重、选项文字不重）在
         *     `field_templates.normalize_template` 里判，不合 422。设定卡分类、故事线的节点模板共用。
         */
        FieldDefBody: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /**
             * Type
             * @enum {string}
             */
            type: "text" | "single" | "multi";
            /** Options */
            options: components["schemas"]["FieldOptionBody"][];
        };
        /** FieldImpactField */
        FieldImpactField: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Cards */
            cards: number;
        };
        /** FieldImpactOption */
        FieldImpactOption: {
            /** Fieldid */
            fieldId: string;
            /** Fieldname */
            fieldName: string;
            /** Optionid */
            optionId: string;
            /** Label */
            label: string;
            /** Cards */
            cards: number;
        };
        /** FieldOption */
        FieldOption: {
            /** Id */
            id: string;
            /** Label */
            label: string;
        };
        /** FieldOptionBody */
        FieldOptionBody: {
            /** Id */
            id: string;
            /** Label */
            label: string;
        };
        /** HTTPValidationError */
        HTTPValidationError: {
            /** Detail */
            detail?: components["schemas"]["ValidationError"][];
        };
        /**
         * HandoffApproveBody
         * @description 作者在网页上批准外部对话里的交接单（MCP 那一路，设计 docs/ai-decide/design-mcp.md 第五节）：批准的是第几版。
         */
        HandoffApproveBody: {
            /** Version */
            version: number;
        };
        /**
         * HandoffBody
         * @description 作者改交接单（`PATCH …/handoffs/{id}`）：整份替换，那几格同 `draft_handoff` 的参数。
         */
        HandoffBody: {
            /** Action */
            action: string;
            /** Chapter Id */
            chapter_id?: string | null;
            /** After Paragraph */
            after_paragraph?: number | null;
            /** From Paragraph */
            from_paragraph?: number | null;
            /** To Paragraph */
            to_paragraph?: number | null;
            /** Head */
            head?: string | null;
            /** Volume Id */
            volume_id?: string | null;
            /** After Id */
            after_id?: string | null;
            /** Title */
            title?: string | null;
            /** Goal */
            goal: string;
            /** Viewpoint */
            viewpoint?: string | null;
            /** Characters */
            characters?: string[];
            /** Length */
            length?: number | null;
            /** Avoid */
            avoid?: string[];
            /** Refs */
            refs?: components["schemas"]["HandoffRefBody"][];
            notes: components["schemas"]["HandoffNotesBody"];
            /**
             * Rationale
             * @default
             */
            rationale: string;
        };
        /** HandoffLastError */
        HandoffLastError: {
            /** Message */
            message: string;
        };
        /** HandoffNotesBody */
        HandoffNotesBody: {
            /** Approach */
            approach: string;
            /** Details */
            details: string[];
            /** Open Questions */
            open_questions?: string[];
        };
        /** HandoffNotesShape */
        HandoffNotesShape: {
            /** Approach */
            approach: string;
            /** Details */
            details: string[];
            /** Open Questions */
            open_questions: string[];
        };
        /** HandoffPatchBody */
        HandoffPatchBody: {
            /** Version */
            version: number;
            handoff: components["schemas"]["HandoffBody"];
        };
        /** HandoffRefBody */
        HandoffRefBody: {
            /** Chapter Id */
            chapter_id: string;
            /** Paragraph Start */
            paragraph_start: number;
            /** Paragraph End */
            paragraph_end: number;
        };
        /**
         * HandoffRefShape
         * @description 交接单里要照应的一处前文（0 起、左闭右开，同 `read_chapter`）。名字照工具参数原样（snake_case），不改成驼峰。
         */
        HandoffRefShape: {
            /** Chapter Id */
            chapter_id: string;
            /** Paragraph Start */
            paragraph_start: number;
            /** Paragraph End */
            paragraph_end: number;
        };
        /**
         * HandoffShape
         * @description 交接单那几格（`draft_handoff` 的参数，snake_case 原样，作者 10-26 再改、单子第 5 条）。
         */
        HandoffShape: {
            /** Action */
            action: string;
            /** Chapter Id */
            chapter_id: string | null;
            /** After Paragraph */
            after_paragraph: number | null;
            /** From Paragraph */
            from_paragraph: number | null;
            /** To Paragraph */
            to_paragraph: number | null;
            /** Head */
            head: string | null;
            /** Volume Id */
            volume_id: string | null;
            /** After Id */
            after_id: string | null;
            /** Title */
            title: string | null;
            /** Goal */
            goal: string;
            /** Viewpoint */
            viewpoint: string | null;
            /** Characters */
            characters: string[];
            /** Length */
            length: number | null;
            /** Avoid */
            avoid: string[];
            /** Refs */
            refs: components["schemas"]["HandoffRefShape"][];
            notes: components["schemas"]["HandoffNotesShape"];
            /** Rationale */
            rationale: string;
        };
        /**
         * HistoryChange
         * @description 清单里的一条。`fields` 是改了的那几格（`changed` 才有；`location` = 位置：换了卷 / 文件夹 / 父节点 / 章；
         *     `order` = 同一组里的先后被挪过）。`plus` / `minus` 只有正文（`chapter`）有：逐字对照里加的、删的字数，新增整章 = 全文字数。
         *     `number` 只有 `chapter` / `chapterOutline` 有：这一章在它那一边的书里是第几章。
         */
        HistoryChange: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Number */
            number: number | null;
            /**
             * Change
             * @enum {string}
             */
            change: "added" | "deleted" | "changed";
            /** Fields */
            fields: ("title" | "text" | "outline" | "timePointId" | "color" | "range" | "body" | "description" | "type" | "value" | "aliases" | "existsFrom" | "existsUntil" | "snapshots" | "aId" | "bId" | "directed" | "useWhen" | "enabled" | "textRefs" | "location" | "order" | "fieldValues" | "fields" | "template" | "scope" | "status")[];
            /** Plus */
            plus: number | null;
            /** Minus */
            minus: number | null;
        };
        /**
         * HistoryChangeDetail
         * @description 一条在 `from` / `to` 两边的内容（方向同 `HistoryComparison`）。`change` 多一种 `unchanged`：这一条两边一样。
         */
        HistoryChangeDetail: {
            /** From */
            from: string;
            /** To */
            to: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Number */
            number: number | null;
            /**
             * Change
             * @enum {string}
             */
            change: "added" | "deleted" | "changed" | "unchanged";
            /** Fields */
            fields: components["schemas"]["HistoryFieldDetail"][];
        };
        /**
         * HistoryComparison
         * @description `from` → `to` 的逐条清单。**方向：`added` 是 `to` 有、`from` 没有的；`deleted` 反过来。**
         */
        HistoryComparison: {
            /** From */
            from: string;
            /** To */
            to: string;
            /** Changes */
            changes: components["schemas"]["HistoryChange"][];
            /** Counts */
            counts: components["schemas"]["HistoryKindCount"][];
            /** Plus */
            plus: number;
            /** Minus */
            minus: number;
            /** Chapterids */
            chapterIds: string[];
        };
        /** HistoryCreate */
        HistoryCreate: {
            /** Label */
            label?: string | null;
            /**
             * Source
             * @default manual
             * @enum {string}
             */
            source: "manual" | "before-apply" | "before-import" | "before-restore" | "before-revert" | "session" | "before-auto";
            /** Itemids */
            itemIds?: string[] | null;
        };
        /**
         * HistoryCurrent
         * @description 「当前」：现在的书相比最近一份（`latestId`）。一份都没存过时 `latestId` 为空、摘要 `first`。
         */
        HistoryCurrent: {
            /** Latestid */
            latestId: string | null;
            /** Identical */
            identical: boolean;
            summary: components["schemas"]["HistorySummary"];
        };
        /** HistoryDeletion */
        HistoryDeletion: {
            /** Deleted */
            deleted: string;
        };
        /**
         * HistoryDiffPart
         * @description 和前端 `diff.ts` 的 `DiffPart` 同形。
         */
        HistoryDiffPart: {
            /** Text */
            text: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "same" | "added" | "removed";
        };
        /**
         * HistoryFieldDetail
         * @description 一格的前后。`before` / `after` 为空 = 这一边没有这一条。`long` 的格子另给逐字对照和它加、删的字数（同一个函数出的）。
         *     设定卡 / 关系卡随时间点变的描述一个时间点一格（`field` 是 `snapshots`，`timePointId` / `timePointName` 说是哪个时间点）。
         */
        HistoryFieldDetail: {
            /**
             * Field
             * @enum {string}
             */
            field: "title" | "text" | "outline" | "timePointId" | "color" | "range" | "body" | "description" | "type" | "value" | "aliases" | "existsFrom" | "existsUntil" | "snapshots" | "aId" | "bId" | "directed" | "useWhen" | "enabled" | "textRefs" | "location" | "order" | "fieldValues" | "fields" | "template" | "scope" | "status";
            /** Timepointid */
            timePointId: string | null;
            /** Timepointname */
            timePointName: string | null;
            /** Changed */
            changed: boolean;
            /** Long */
            long: boolean;
            before: components["schemas"]["HistoryFieldValue"] | null;
            after: components["schemas"]["HistoryFieldValue"] | null;
            /** Diff */
            diff: components["schemas"]["HistoryDiffPart"][] | null;
            /** Plus */
            plus: number | null;
            /** Minus */
            minus: number | null;
        };
        /**
         * HistoryFieldValue
         * @description 一格在一边的值。按格子的种类只填一两样，其余为空：
         *
         *     - 文字格（名字、正文、纲、描述、颜色、分类、关系线上的字……）：`text`；
         *     - 指着别处的（`location`、`timePointId`、`existsFrom` / `existsUntil`、`aId` / `bId`）：`ref` 是 id，`text` 是它的名字；
         *     - 是 / 否（`enabled`、`directed`）：`flag`；别名（`aliases`）：`items`；
         *     - `order`：`number`，同一组里第几个（从 1 数）；
         *     - 节拍的 `range`：`range`（UTF-16 偏移，同存的），`text` 是它圈住的那一段正文；
         *     - `textRefs`：`spans`。
         */
        HistoryFieldValue: {
            /** Text */
            text: string | null;
            /** Ref */
            ref: string | null;
            /** Flag */
            flag: boolean | null;
            /** Items */
            items: string[] | null;
            /** Number */
            number: number | null;
            range: components["schemas"]["BeatTextRange"] | null;
            /** Spans */
            spans: components["schemas"]["HistorySpan"][] | null;
        };
        /**
         * HistoryItemCurrent
         * @description 「现在」那一行：现在的书里它在不在、叫什么，相比最近一份怎么了。
         */
        HistoryItemCurrent: {
            /** Change */
            change: ("added" | "deleted" | "changed" | "unchanged") | null;
            /** Fields */
            fields: ("title" | "text" | "outline" | "timePointId" | "color" | "range" | "body" | "description" | "type" | "value" | "aliases" | "existsFrom" | "existsUntil" | "snapshots" | "aId" | "bId" | "directed" | "useWhen" | "enabled" | "textRefs" | "location" | "order" | "fieldValues" | "fields" | "template" | "scope" | "status")[];
            /** Plus */
            plus: number | null;
            /** Minus */
            minus: number | null;
            /**
             * Presence
             * @enum {string}
             */
            presence: "present" | "absent";
            /** Name */
            name: string | null;
        };
        /**
         * HistoryItemHistory
         * @description `GET /history/item`：这一样（章、卡、时间点……比对那 15 类）在各份存档里的样子，新的在前。拿回某一版走
         *     `POST /history/{versionId}/take-back`，先看会怎样走 `GET` 同一条。
         */
        HistoryItemHistory: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
            /**
             * Name
             * @description 现在的名字；现在没了，取最近一份里有它的那一份里的名字。
             */
            name: string;
            current: components["schemas"]["HistoryItemCurrent"];
            /** Versions */
            versions: components["schemas"]["HistoryItemVersion"][];
        };
        /** HistoryItemKey */
        HistoryItemKey: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
        };
        /** HistoryItemRef */
        HistoryItemRef: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
        };
        /**
         * HistoryItemVersion
         * @description 这一样在一份存档里的样子（同 `GET /history` 那一行的几格，加这一样在不在、叫什么、相比列表里紧挨在下面那一份怎么了）。
         */
        HistoryItemVersion: {
            /** Change */
            change: ("added" | "deleted" | "changed" | "unchanged") | null;
            /** Fields */
            fields: ("title" | "text" | "outline" | "timePointId" | "color" | "range" | "body" | "description" | "type" | "value" | "aliases" | "existsFrom" | "existsUntil" | "snapshots" | "aId" | "bId" | "directed" | "useWhen" | "enabled" | "textRefs" | "location" | "order" | "fieldValues" | "fields" | "template" | "scope" | "status")[];
            /** Plus */
            plus: number | null;
            /** Minus */
            minus: number | null;
            /** Versionid */
            versionId: string;
            /** Createdat */
            createdAt: string;
            /** Label */
            label: string;
            /**
             * Source
             * @description manual / before-apply / before-import / before-restore / before-revert / session / before-auto / before-delete / hourly；更新的版本写下的别的种类也照样列出来。
             */
            source: string;
            /** Readable */
            readable: boolean;
            /**
             * Presence
             * @description 读不了为空。
             */
            presence: ("present" | "absent") | null;
            /**
             * Name
             * @description 这一份里它叫什么；那一份里没有它、或者读不了，为空。
             */
            name: string | null;
        };
        /**
         * HistoryKindCount
         * @description 一类里新增 / 删掉 / 改了各几条。
         */
        HistoryKindCount: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Added */
            added: number;
            /** Deleted */
            deleted: number;
            /** Changed */
            changed: number;
        };
        /** HistoryListEntry */
        HistoryListEntry: {
            /** Id */
            id: string;
            /** Createdat */
            createdAt: string;
            /** Label */
            label: string;
            /** Packagetitle */
            packageTitle: string;
            /**
             * Source
             * @description manual / before-apply / before-import / before-restore / before-revert / session / before-auto / before-delete / hourly；更新的版本写下的别的种类也照样列出来。
             */
            source: string;
            summary: components["schemas"]["HistorySummary"];
        };
        /** HistoryRename */
        HistoryRename: {
            /** Label */
            label: string;
        };
        /** HistoryRestoreImpact */
        HistoryRestoreImpact: {
            /** Packagetitle */
            packageTitle: string;
            /** Createdat */
            createdAt: string;
            /** Integrityok */
            integrityOk: boolean;
        };
        /** HistoryRestoreResponse */
        HistoryRestoreResponse: {
            /** Revision */
            revision: number;
            /** Beforerestoreid */
            beforeRestoreId: string;
            /** Packagetitle */
            packageTitle: string;
        };
        /**
         * HistorySpan
         * @description 计划节点的一条正文引用：从哪一章（哪一拍）到哪一章（哪一拍），名字按它那一边的书翻好。
         */
        HistorySpan: {
            from: components["schemas"]["HistorySpanEnd"];
            to: components["schemas"]["HistorySpanEnd"];
            /** Timepointid */
            timePointId: string | null;
            /** Timepointname */
            timePointName: string | null;
        };
        /** HistorySpanEnd */
        HistorySpanEnd: {
            /** Chapterid */
            chapterId: string | null;
            /** Chaptername */
            chapterName: string | null;
            /** Chapternumber */
            chapterNumber: number | null;
            /** Beatid */
            beatId: string | null;
            /** Beatname */
            beatName: string | null;
        };
        /**
         * HistorySummary
         * @description 一份相比 `baseId` 那一份改了什么（`GET /history` 每一行、「当前」那一行）。
         *
         *     `status`：`ok` 比出来了；`first` 下面没有更早的了（`baseId` 为空）；`base-missing` 下面那一份（`baseId`）的文件没了 / 读不了；
         *     `missing` 这一份自己的文件没了 / 读不了。后三种 `counts` 为空、字数为 0。`counts` 只列有变化的那几类，先后同清单；
         *     `plus` / `minus` 是正文（`chapter` 那一类）逐字对照里加的、删的字数合计；`chapterIds` 是 `chapter` 那一类的每一条（「本章」筛选用）。
         */
        HistorySummary: {
            /**
             * Status
             * @enum {string}
             */
            status: "ok" | "first" | "base-missing" | "missing";
            /** Baseid */
            baseId: string | null;
            /** Counts */
            counts: components["schemas"]["HistoryKindCount"][];
            /** Plus */
            plus: number;
            /** Minus */
            minus: number;
            /** Chapterids */
            chapterIds: string[];
        };
        /**
         * HistoryTakeBackNeed
         * @description 拿回这一样之前得先有的另一样（现在书里没有了）：关系卡的一头、章在的那一卷、卡某一刻的那个时间点、时间点在的文件夹……
         *     `why` 是为什么要它（一句人话）；`available` 为假 = 那一份里也没有它，这一次拿不回。牵连的牵连也列在这里（摊平，不重复）。
         */
        HistoryTakeBackNeed: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Why */
            why: string;
            /** Available */
            available: boolean;
        };
        /**
         * HistoryTakeBackPreview
         * @description `GET /history/{version_id}/take-back`：只拿回这一样会怎样，不写。
         *
         *     `action`：`replace` 现在还在、换回那一份里的样子；`putBack` 现在没了、放回原来的位置；`none` 没什么可拿回（和现在一样，或者那一份里
         *     还没有它）。`detail` 是会变的那几格（同 `GET /history/compare/entry?from=current&to=<version_id>`：`before` 是现在、`after` 是那一份）。
         *     `canTakeBack` 为假时 `why` 是一句人话。
         */
        HistoryTakeBackPreview: {
            /** Versionid */
            versionId: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
            /** Name */
            name: string;
            /**
             * Action
             * @enum {string}
             */
            action: "replace" | "putBack" | "none";
            detail: components["schemas"]["HistoryChangeDetail"];
            /** Needs */
            needs: components["schemas"]["HistoryTakeBackNeed"][];
            /** Cantakeback */
            canTakeBack: boolean;
            /** Why */
            why: string | null;
        };
        /**
         * HistoryTakeBackRequest
         * @description 「只拿回这一样」：那一份里的 `kind` / `id` 那一条。`also`：作者在预览里勾上的牵连（`needs` 里的几条），一起拿回。
         */
        HistoryTakeBackRequest: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
            /** Id */
            id: string;
            /** Also */
            also?: components["schemas"]["HistoryItemRef"][] | null;
        };
        /**
         * HistoryTakeBackResponse
         * @description `POST /history/{version_id}/take-back`：拿回了。先存的那一份「还原前」从历史里能退回去。
         */
        HistoryTakeBackResponse: {
            /** Revision */
            revision: number;
            /**
             * Beforerestoreid
             * @description 拿回之前先存的那一份「还原前」的 id（同「只拿回这一章」、整本还原）。
             */
            beforeRestoreId: string;
            /**
             * Restored
             * @description 这一次拿回的每一样：这一条在前，勾上的牵连在后。
             */
            restored: components["schemas"]["HistoryItemKey"][];
            /**
             * Unplacedbeatids
             * @description 这一次变成没落位的节拍（拿回章、节拍时才可能有，规矩同「只拿回这一章」）。
             */
            unplacedBeatIds: string[];
        };
        /**
         * HistoryTimeline
         * @description 按 (时刻, 条目类型, id) 倒排（新的在前；同一毫秒的几条先后固定，EXP-BATCH45 第 2 条）。`next_before`：还有更早的，下一页带
         *     `before=<它>`（不透明的字串，原样带回）；没有了是空。
         */
        HistoryTimeline: {
            /** Entries */
            entries: (components["schemas"]["TimelineSnapshot"] | components["schemas"]["TimelineDeletion"])[];
            /** Nextbefore */
            nextBefore: string | null;
        };
        /** HistoryVersion */
        HistoryVersion: {
            /** Id */
            id: string;
            /** Createdat */
            createdAt: string;
            /** Label */
            label: string;
            /** Packagetitle */
            packageTitle: string;
            /**
             * Source
             * @description manual / before-apply / before-import / before-restore / before-revert / session / before-auto / before-delete / hourly；更新的版本写下的别的种类也照样列出来。
             */
            source: string;
        };
        /** ImportedModelSettingsAdded */
        ImportedModelSettingsAdded: {
            /**
             * Added
             * @description 加了几个档案。
             */
            added: number;
            /**
             * Renamed
             * @description 其中几个和这台电脑上的档案同 id，换了新 id（名字照旧，已有的一个不动）。
             */
            renamed: number;
            /**
             * Choices
             * @description 补上了哪几个选择（对话 / 索引 / 正文模型）：只补这台电脑上还空着的那几格。
             */
            choices: ("agent" | "organizer" | "writer")[];
        };
        /** ImportedModelSettingsOffer */
        ImportedModelSettingsOffer: {
            /**
             * Profiles
             * @description 这台电脑上（导出时）/ 包里（导入时）几个模型档案。
             */
            profiles: number;
            /**
             * Withkey
             * @description 其中几个带着 API 密钥。
             */
            withKey: number;
            /**
             * Token
             * @description 作者点了「加进来」时交回 `POST /packages/import/model-settings` 的领取码；只在这个进程里、30 分钟内、用一次。
             */
            token: string;
        };
        /** IndexedName */
        IndexedName: {
            /** Id */
            id: string;
            /** Canonical */
            canonical: string;
            /** Aliases */
            aliases: string[];
            /**
             * Kind
             * @enum {string}
             */
            kind: "人物" | "地点" | "物品" | "其他";
            /** Cardid */
            cardId: string | null;
            /** Count */
            count: number;
            /** Chaptercount */
            chapterCount: number;
            first: components["schemas"]["IndexedNamePlace"] | null;
            last: components["schemas"]["IndexedNamePlace"] | null;
        };
        /** IndexedNameDetail */
        IndexedNameDetail: {
            /** Id */
            id: string;
            /** Canonical */
            canonical: string;
            /** Aliases */
            aliases: string[];
            /**
             * Kind
             * @enum {string}
             */
            kind: "人物" | "地点" | "物品" | "其他";
            /** Cardid */
            cardId: string | null;
            /** Count */
            count: number;
            /** Chaptercount */
            chapterCount: number;
            first: components["schemas"]["IndexedNamePlace"] | null;
            last: components["schemas"]["IndexedNamePlace"] | null;
            /** Offset */
            offset: number;
            /** Limit */
            limit: number;
            /** Occurrences */
            occurrences: components["schemas"]["IndexedNameOccurrence"][];
        };
        /** IndexedNameList */
        IndexedNameList: {
            /** Total */
            total: number;
            /** Offset */
            offset: number;
            /** Limit */
            limit: number;
            /** Names */
            names: components["schemas"]["IndexedName"][];
        };
        /** IndexedNameOccurrence */
        IndexedNameOccurrence: {
            /** Chapternumber */
            chapterNumber: number;
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
            /** Paragraphno */
            paragraphNo: number;
            /** Excerpt */
            excerpt: string;
        };
        /** IndexedNamePlace */
        IndexedNamePlace: {
            /** Chapternumber */
            chapterNumber: number;
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
            /** Paragraphno */
            paragraphNo: number;
        };
        /**
         * InvertedCard
         * @description 挪了以后在场区间会颠倒的一张卡（EXP-BATCH3 单 10 · T6）：`title` 是屏幕上的名字（关系卡是「A → B」/「A — B」）。
         */
        InvertedCard: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "concept" | "relation";
            /** Id */
            id: string;
            /** Title */
            title: string;
        };
        /**
         * LedgerChapter
         * @description 未回收事项账（第 2b 步，`open_threads.py`）说到的一章：书序第几章（1 起，空章也算号）。
         */
        LedgerChapter: {
            /** Chapternumber */
            chapterNumber: number;
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
        };
        /** LedgerError */
        LedgerError: {
            /** Code */
            code: string;
            /** Message */
            message: string;
            /** Detail */
            detail: string;
            /** At */
            at: string | null;
            /** Attempts */
            attempts: number;
        };
        /** LedgerPlace */
        LedgerPlace: {
            /** Chapternumber */
            chapterNumber: number;
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
            /** Paragraphno */
            paragraphNo: number;
        };
        /**
         * LedgerStoppedAt
         * @description 账停在这一章：`index_not_ready` 这一章的索引还没做好或过期 / `not_recorded` 还没记到 / `changed` 这一章的索引变了、等重记 /
         *     `failed` 记这一章连错满三次。
         */
        LedgerStoppedAt: {
            /** Chapternumber */
            chapterNumber: number;
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
            /**
             * Reason
             * @enum {string}
             */
            reason: "index_not_ready" | "not_recorded" | "changed" | "failed";
        };
        /** LedgerThread */
        LedgerThread: {
            /** Id */
            id: string;
            /** Text */
            text: string;
            /**
             * State
             * @enum {string}
             */
            state: "open" | "resolved";
            opened: components["schemas"]["LedgerPlace"];
            resolved: components["schemas"]["LedgerPlace"] | null;
        };
        /**
         * LedgerThreadList
         * @description `GET /organizer/threads`：账到第 `asOf` 章为止（含；不超过账记到的那一章）的一页事，按埋下的先后。
         */
        LedgerThreadList: {
            recordedThrough: components["schemas"]["LedgerChapter"] | null;
            stoppedAt: components["schemas"]["LedgerStoppedAt"] | null;
            /** Progress */
            progress: string;
            asOf: components["schemas"]["LedgerChapter"] | null;
            /**
             * Status
             * @enum {string}
             */
            status: "open" | "resolved" | "all";
            /** Opencount */
            openCount: number;
            /** Resolvedcount */
            resolvedCount: number;
            /** Total */
            total: number;
            /** Offset */
            offset: number;
            /** Limit */
            limit: number;
            /** Threads */
            threads: components["schemas"]["LedgerThread"][];
        };
        /**
         * ListedChangeItem
         * @description 协作栏直接显示「撤回这一批」，不必为读批号逐条做撤回判定。
         */
        ListedChangeItem: {
            /** Id */
            id: string;
            /** Setid */
            setId: string;
            /** Position */
            position: number;
            /** Kind */
            kind: string;
            /** Target */
            target: {
                [key: string]: unknown;
            };
            /** Payload */
            payload: {
                [key: string]: unknown;
            };
            /** Rationale */
            rationale: string;
            /** Base */
            base: {
                [key: string]: unknown;
            };
            /** Variantgroup */
            variantGroup: string;
            /** Variantindex */
            variantIndex: number;
            /** Editedbyauthor */
            editedByAuthor: boolean;
            /** Originalpayload */
            originalPayload?: {
                [key: string]: unknown;
            } | null;
            /**
             * Status
             * @enum {string}
             */
            status: "pending" | "adopted" | "rejected" | "superseded" | "stale" | "reverted";
            /** Application */
            application?: {
                [key: string]: unknown;
            } | null;
            /** Adoptedat */
            adoptedAt?: string | null;
            /** Revertedat */
            revertedAt?: string | null;
            /** Outcomenote */
            outcomeNote?: string | null;
            /** Derivedfromitemid */
            derivedFromItemId?: string | null;
            /** Versionrootid */
            versionRootId: string;
            /** Versionnumber */
            versionNumber: number;
            /** Batchid */
            batchId: string | null;
            /** Batchsize */
            batchSize: number;
        };
        /**
         * LockRef
         * @description 一把显式锁（作者 10-21「锁定」，`backend/locks.py`）：锁的是哪一种、哪一个。
         */
        LockRef: {
            /**
             * Kind
             * @description 锁的哪一种：卷、章、节拍、故事线、计划节点、时间点（分组也是它）、整张卡（设定卡或关系卡）、卡的某一版、参考资料。
             * @enum {string}
             */
            kind: "volume" | "chapter" | "beat" | "story_line" | "plan_node" | "time_point" | "card" | "card_version" | "material";
            /**
             * Id
             * @description 那一样的 id；card_version 是卡的 id。
             */
            id: string;
            /**
             * Versionkey
             * @description 只有 card_version 有：那一版的时间点 id，最初那一版是 origin；别的种类是 null。
             */
            versionKey: string | null;
        };
        /**
         * LockToggle
         * @description 点一下锁（作者 10-21「锁定」）：锁的哪一种、哪一个；卡的某一版另带 versionKey（时间点 id，最初那一版写 origin）。规矩见 `locks.toggled_locks`。
         */
        LockToggle: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "volume" | "chapter" | "beat" | "story_line" | "plan_node" | "time_point" | "card" | "card_version" | "material";
            /** Id */
            id: string;
            /** Versionkey */
            versionKey?: string | null;
        };
        /**
         * LockToggleResponse
         * @description 点一下之后（`POST /locks/toggle`）：新的 revision，和这一下之后全书的显式锁（同 `GET /work` 的 `locks`，不用再读一遍作品）。
         */
        LockToggleResponse: {
            /** Revision */
            revision: number;
            /** Locks */
            locks: components["schemas"]["LockRef"][];
        };
        /**
         * ManagedRound
         * @description 管理里读一条对话的一轮：同协作栏那一轮，多两格。`deleted` 这一轮看不见（单删的，或者整条已删除）；`deletedAt` 单删那一刻，整条删的是 `null`。
         */
        ManagedRound: {
            /** Id */
            id: string;
            /** Createdat */
            createdAt: string;
            /** Focus */
            focus: {
                [key: string]: unknown;
            };
            /** Usermessage */
            userMessage: string;
            /** Contexttext */
            contextText: string;
            /** Segments */
            segments: components["schemas"]["AgentSegment"][];
            /** Toolcalls */
            toolCalls: components["schemas"]["AgentToolCall"][];
            /** Assistanttext */
            assistantText: string;
            /** Assistanttextunavailable */
            assistantTextUnavailable: boolean;
            /** Forcedskills */
            forcedSkills: components["schemas"]["AgentForcedSkill"][];
            quote: components["schemas"]["AgentRoundQuote"] | null;
            /** Mentions */
            mentions: components["schemas"]["AgentRoundMention"][];
            /** Ended */
            ended: ("stopped" | "failed") | null;
            usage: components["schemas"]["AgentRoundUsage"] | null;
            model: components["schemas"]["AgentRoundModel"] | null;
            writer: components["schemas"]["AgentRoundWriter"] | null;
            auto: components["schemas"]["AgentRoundAuto"] | null;
            /** Autosteps */
            autoSteps: components["schemas"]["AgentAutoStep"][];
            /** Mode */
            mode: ("readonly" | "review" | "continuous" | "auto") | null;
            persona: components["schemas"]["AgentRoundPersona"] | null;
            /** Deleted */
            deleted: boolean;
            /** Deletedat */
            deletedAt: string | null;
        };
        /**
         * ManagedThread
         * @description 管理里读一条对话：全部轮次都在（已删除的也在、标出来），全部交接单都在。
         */
        ManagedThread: {
            /** Threadid */
            threadId: string;
            /**
             * Status
             * @enum {string}
             */
            status: "shown" | "archived" | "deleted";
            /** Statusat */
            statusAt: string | null;
            /** Focus */
            focus: {
                [key: string]: unknown;
            };
            /** Rounds */
            rounds: components["schemas"]["ManagedRound"][];
            /** Handoffs */
            handoffs: components["schemas"]["AgentHandoff"][];
            /** Modechanges */
            modeChanges: components["schemas"]["AgentModeChange"][];
            /** Title */
            title?: string | null;
            /** Titleat */
            titleAt?: string | null;
        };
        /**
         * ManagedThreadSummary
         * @description 管理里的一条对话。`roundCount` 显示中的轮次、`deletedRoundCount` 单删的轮次；`firstMessage` 是最早那一轮作者的话（含已删除的那一轮）。
         */
        ManagedThreadSummary: {
            /** Threadid */
            threadId: string;
            /**
             * Status
             * @enum {string}
             */
            status: "shown" | "archived" | "deleted";
            /** Statusat */
            statusAt: string | null;
            /** Focus */
            focus: {
                [key: string]: unknown;
            };
            /** Createdat */
            createdAt: string;
            /** Updatedat */
            updatedAt: string;
            /** Roundcount */
            roundCount: number;
            /** Deletedroundcount */
            deletedRoundCount: number;
            /** Firstmessage */
            firstMessage: string | null;
            /** Lastmessage */
            lastMessage: string | null;
            /** Title */
            title?: string | null;
            /** Titleat */
            titleAt?: string | null;
        };
        /** ManuscriptImportBody */
        ManuscriptImportBody: {
            /** Text */
            text: string;
            /** Filename */
            filename?: string | null;
            /** Overrides */
            overrides?: {
                [key: string]: "volume" | "chapter" | "prose";
            };
        };
        /** ManuscriptPreviewBody */
        ManuscriptPreviewBody: {
            /** Text */
            text?: string | null;
            /** Texthash */
            textHash?: string | null;
            /** Filename */
            filename?: string | null;
            /** Overrides */
            overrides?: {
                [key: string]: "volume" | "chapter" | "prose";
            };
        };
        /**
         * MapSegment
         * @description 全书地图的一段（第 2b 步，`book_map.py`）：一卷，或者十章一段。`summary` 截过的标 `cut`；还没做的是 `null`。
         */
        MapSegment: {
            /** Id */
            id: string;
            /** Number */
            number: number;
            /** Volumeid */
            volumeId: string | null;
            /** Volumetitle */
            volumeTitle: string | null;
            /** Fromchapter */
            fromChapter: number;
            /** Tochapter */
            toChapter: number;
            /** Chaptercount */
            chapterCount: number;
            /**
             * State
             * @enum {string}
             */
            state: "done" | "stale" | "pending";
            /** Summary */
            summary: string | null;
            /** Cut */
            cut: boolean;
            /** Builtat */
            builtAt: string | null;
            error: components["schemas"]["MapSegmentError"] | null;
        };
        /** MapSegmentError */
        MapSegmentError: {
            /** Code */
            code: string;
            /** Message */
            message: string;
            /** Detail */
            detail: string;
            /** At */
            at: string | null;
            /** Attempts */
            attempts: number;
        };
        /** MaskedApiKey */
        MaskedApiKey: {
            /** Configured */
            configured: boolean;
            /** Hint */
            hint?: string | null;
        };
        /** Material */
        Material: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Usewhen */
            useWhen: string;
            /** Body */
            body: string;
        };
        /** MaterialBase */
        MaterialBase: {
            /** Title */
            title?: string | null;
            /** Usewhen */
            useWhen?: string | null;
            /** Body */
            body?: string | null;
        };
        /** MaterialCreate */
        MaterialCreate: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /**
             * Usewhen
             * @default
             */
            useWhen: string;
            /**
             * Body
             * @default
             */
            body: string;
        };
        /** MaterialOrder */
        MaterialOrder: {
            /** Materialids */
            materialIds: string[];
        };
        /** MaterialPatch */
        MaterialPatch: {
            /** Title */
            title?: string | null;
            /** Usewhen */
            useWhen?: string | null;
            /** Body */
            body?: string | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["MaterialBase"] | null;
        };
        /**
         * McpConfirmBody
         * @description 外部 AI 工具采纳 / 批准交接单前是否要求客户端弹框确认（全局开关）。
         */
        McpConfirmBody: {
            /** Confirmelicit */
            confirmElicit: boolean;
        };
        /**
         * McpConnectionResponse
         * @description `GET /settings/mcp`、`POST /settings/mcp/key`（外面的 AI 工具经 MCP 连进来，设计 docs/ai-decide/design-mcp.md 第一节；作者 11-26 定要钥匙）：
         *     连接钥匙和入口路径。
         *
         *     ~~地址的主机和端口照浏览器开着的那一个拼~~：开发版页面开在 5174（vite），MCP 要直连后台 8000，页面拼不出来。`url` 是后台照这一次请求进来的那个监听地址
         *     （`scope["server"]`，经 vite 反代进来的也是后台自己那个端口）拼好的整条地址；`dataDir` 是设置（连服务商 API Key）所在的那个文件夹——开发版是仓库的
         *     `data/`，便携版是运行文件夹的 `data/`；设置页照它生成各家 AI 工具「不许读写」的权限配置（设计原则 P2）。书的位置另看作品文件夹（`GET /settings/works-root`
         *     的 `effective`）。两格都是 MCP 第一步 1b 加的（fe 代做后端，CONTROL 11-26 定），真可选。
         */
        McpConnectionResponse: {
            /** Key */
            key: string;
            /** Path */
            path: string;
            /** Url */
            url?: string | null;
            /** Datadir */
            dataDir?: string | null;
            /**
             * Confirmelicit
             * @default false
             */
            confirmElicit: boolean;
        };
        /**
         * McpRefusedCall
         * @description `GET /agent/mcp-refused` 的一条（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：外面的 AI 工具没先开一轮就调别的工具、或者带了认不得的轮次，
         *     没有对话可挂，记进 `mcp_refused` 那本账（`mcp_record.record_refused`）。「协作对话管理」里给作者看它试过什么、被退回的那一句。
         */
        McpRefusedCall: {
            /** At */
            at: string;
            /** Toolname */
            toolName: string;
            /** Arguments */
            arguments: {
                [key: string]: unknown;
            };
            /** Why */
            why: string;
            /** Clientname */
            clientName?: string | null;
        };
        /** ModelOption */
        ModelOption: {
            /** Qualified */
            qualified: string;
            /** Providerid */
            providerId: string;
            /** Providername */
            providerName: string;
            /** Model */
            model: string;
            /** Contextwindow */
            contextWindow?: number | null;
            /** Contextwindowsource */
            contextWindowSource?: ("setting" | "table" | "default" | "learned") | null;
        };
        /** ModelSettingsCount */
        ModelSettingsCount: {
            /**
             * Profiles
             * @description 这台电脑上（导出时）/ 包里（导入时）几个模型档案。
             */
            profiles: number;
            /**
             * Withkey
             * @description 其中几个带着 API 密钥。
             */
            withKey: number;
        };
        /** ModelSettingsExpired */
        ModelSettingsExpired: {
            /**
             * Error
             * @constant
             */
            error: "model_settings_expired";
            /** Detail */
            detail: string;
        };
        /** ModelSettingsResponse */
        ModelSettingsResponse: {
            /** Model */
            model: string | null;
            /** Profilename */
            profileName: string | null;
            /** Modelname */
            modelName: string | null;
            /** Reasoningeffort */
            reasoningEffort: string | null;
            /** Configpath */
            configPath: string;
            /** Settingsrecovery */
            settingsRecovery?: {
                [key: string]: string;
            } | null;
            /** Profiles */
            profiles?: components["schemas"]["ProviderProfileView"][];
            /** Models */
            models?: components["schemas"]["ModelOption"][];
            modelStatus: components["schemas"]["ModelStatus"];
            /** Organizermodel */
            organizerModel: string | null;
            /** Organizerreasoningeffort */
            organizerReasoningEffort: string | null;
            organizerModelStatus: components["schemas"]["ModelStatus"];
            /** Writermodel */
            writerModel: string | null;
            /** Writerreasoningeffort */
            writerReasoningEffort: string | null;
            writerModelStatus: components["schemas"]["ModelStatus"];
        };
        /**
         * ModelSettingsTokenBody
         * @description `POST /packages/import/model-settings`（单 34）：导入回包里给的那个领取码。
         */
        ModelSettingsTokenBody: {
            /** Token */
            token: string;
        };
        /** ModelStatus */
        ModelStatus: {
            /** Usable */
            usable: boolean;
            /** Reason */
            reason: string | null;
        };
        /**
         * ModelStatusResponse
         * @description `GET /agent/model-status`（BACKUP2 第 2 条）：这本书能说话。不能说话时回 503，回包同 `/agent/chat` 那两种（`error` + `detail`）。
         */
        ModelStatusResponse: {
            /**
             * Configured
             * @constant
             */
            configured: true;
        };
        /** NarrativePoint */
        "NarrativePoint-Input": {
            /** Chapterid */
            chapterId: string;
            /** Beatid */
            beatId?: string | null;
        };
        /** NarrativePoint */
        "NarrativePoint-Output": {
            /** Chapterid */
            chapterId: string;
            /** Beatid */
            beatId: string | null;
        };
        /**
         * NoNextChapter
         * @description 全书最后一章「拆分内容并入下一章」：409，一笔不写。`detail` 是上屏的那一句（「已是全书最后一章，没有下一章。」）。
         */
        NoNextChapter: {
            /**
             * Error
             * @constant
             */
            error: "no_next_chapter";
            /** Detail */
            detail: string;
        };
        /** NodeFieldImpactField */
        NodeFieldImpactField: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Nodes */
            nodes: number;
        };
        /** NodeFieldImpactOption */
        NodeFieldImpactOption: {
            /** Fieldid */
            fieldId: string;
            /** Fieldname */
            fieldName: string;
            /** Optionid */
            optionId: string;
            /** Label */
            label: string;
            /** Nodes */
            nodes: number;
        };
        /**
         * Note
         * @description 一张笔记。标题不单独存：正文第一行非空的字就是（前端算）。
         */
        Note: {
            /** Id */
            id: string;
            /** Body */
            body: string;
            /** Createdat */
            createdAt: string;
            /** Updatedat */
            updatedAt: string;
            /**
             * Folderid
             * @description 放在哪个笔记文件夹里；空 = 最外层。
             */
            folderId: string | null;
        };
        /** NoteBase */
        NoteBase: {
            /** Body */
            body: string;
        };
        /**
         * NoteCreate
         * @description 笔记：只有 id 和正文（照 `MaterialCreate`）。没有标题（正文第一行就是）、没有位置（按最后修改时间排）、时间由后端记。
         *
         *     可以直接建在某个文件夹里（`folderId`；不给 = 最外层）。
         *
         *     ~~时间不能从请求里写~~：撤回 AI 提议的「删笔记」要一样不少地放回（G 单，作者 10-15），连建的时间、最后改的时间——列表按最后修改
         *     时间排，记成现在它就跳到最前面。所以多两格可选的 `createdAt` / `updatedAt`，**只有撤回删笔记时前端带**；不给照旧是现在。
         */
        NoteCreate: {
            /** Id */
            id: string;
            /**
             * Body
             * @default
             */
            body: string;
            /** Folderid */
            folderId?: string | null;
            /** Createdat */
            createdAt?: string | null;
            /** Updatedat */
            updatedAt?: string | null;
        };
        /**
         * NoteFolder
         * @description 一个笔记文件夹。能套文件夹；没有位置——同一层按名字排（后端排好）。
         */
        NoteFolder: {
            /** Id */
            id: string;
            /**
             * Parentid
             * @description 上一层文件夹；空 = 最外层。
             */
            parentId: string | null;
            /** Title */
            title: string;
        };
        /**
         * NoteFolderCreate
         * @description 笔记文件夹：id（前端铸的 ULID）、名字、放在哪个文件夹底下（不给 = 最外层）。没有位置：同一层按名字排。
         */
        NoteFolderCreate: {
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Parentid */
            parentId?: string | null;
        };
        /**
         * NoteFolderDeletionResponse
         * @description 删一个笔记文件夹：`deleted` 是删掉的文件夹（它自己在最前），里面的笔记一起没了。
         */
        NoteFolderDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            /** Deletednotes */
            deletedNotes: string[];
            /**
             * Beforedeleteid
             * @description 删之前存的那一份存档点；空文件夹不存，是空。
             */
            beforeDeleteId: string | null;
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /**
         * NoteFolderLocation
         * @description 挪一个文件夹：挂到哪个文件夹底下。必填，`null` 就是挪回最外层。
         */
        NoteFolderLocation: {
            /** Parentid */
            parentId: string | null;
        };
        /**
         * NoteFolderPatch
         * @description 改文件夹只改名字；挪它走 `PUT /note-folders/{id}/location`。
         */
        NoteFolderPatch: {
            /** Title */
            title?: string | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["TitleBase"] | null;
        };
        /**
         * NoteLocation
         * @description 挪一张笔记：放进哪个文件夹。**必填**，`null` 就是挪回最外层（不给和给 `null` 不是一回事，同 `ChapterLocation`）。
         */
        NoteLocation: {
            /** Folderid */
            folderId: string | null;
        };
        /**
         * NotePatch
         * @description 改笔记正文。`updatedAt`（G 单）：**只有撤回 AI 提议的「改正文」时前端带**，连最后修改时间一起写回去——笔记按它排，记成现在它就
         *     跳到最前面，不是原样。不给照旧是现在。
         */
        NotePatch: {
            /** Body */
            body?: string | null;
            /** Updatedat */
            updatedAt?: string | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。`updatedAt` 不收底稿。 */
            base?: components["schemas"]["NoteBase"] | null;
        };
        /**
         * OpenThreadBody
         * @description `PUT /agent/open-thread`（单 32）：记下开着哪条对话。`kind` 是 thread（带 `threadId`）/ list（停在对话目录）/ new（一条还没说过话的新对话）。
         */
        OpenThreadBody: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "thread" | "list" | "new";
            /** Threadid */
            threadId?: string | null;
        };
        /**
         * OpenThreadState
         * @description 这本书上次开着哪条对话（`GET` / `PUT /agent/open-thread`，单 32）：`kind` 是 thread（`threadId` 那一条）/ list（停在对话目录）/
         *     new（一条还没说过话的新对话）；`threadId` 只有 thread 那一种有，别的是 `null`。
         */
        OpenThreadState: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "thread" | "list" | "new";
            /** Threadid */
            threadId: string | null;
        };
        /**
         * OrganizerBlocked
         * @description 停下了（密钥被拒、找不到模型、连着两章错满三次……）：等作者改索引模型的设置或者点「继续」。
         */
        OrganizerBlocked: {
            /** Code */
            code: string;
            /** Message */
            message: string;
        };
        /** OrganizerChapter */
        OrganizerChapter: {
            /** Index */
            index: number;
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
            /**
             * State
             * @enum {string}
             */
            state: "done" | "stale" | "pending" | "failed" | "empty";
            /** Working */
            working: boolean;
            /** Paragraphcount */
            paragraphCount: number | null;
            /** Summary */
            summary: string | null;
            /** Keyevents */
            keyEvents: components["schemas"]["OrganizerKeyEvent"][];
            /** Names */
            names: components["schemas"]["OrganizerName"][];
            /** Opened */
            opened: components["schemas"]["OrganizerThread"][];
            /** Resolved */
            resolved: components["schemas"]["OrganizerThread"][];
            /** Model */
            model: string | null;
            /** Builtat */
            builtAt: string | null;
            error: components["schemas"]["OrganizerChapterError"] | null;
        };
        /** OrganizerChapterError */
        OrganizerChapterError: {
            /** Code */
            code: string;
            /** Message */
            message: string;
            /** Detail */
            detail: string;
            /** At */
            at: string | null;
            /** Attempts */
            attempts: number;
        };
        /** OrganizerChapters */
        OrganizerChapters: {
            /** Total */
            total: number;
            /** First */
            first: number;
            /** Last */
            last: number;
            /** Chapters */
            chapters: components["schemas"]["OrganizerChapter"][];
        };
        /** OrganizerCurrent */
        OrganizerCurrent: {
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
            /** Index */
            index: number;
        };
        /** OrganizerKeyEvent */
        OrganizerKeyEvent: {
            /** Fromparagraph */
            fromParagraph: number;
            /** Toparagraph */
            toParagraph: number;
            /** Text */
            text: string;
        };
        /** OrganizerLastError */
        OrganizerLastError: {
            /** Chapterid */
            chapterId: string;
            /** Title */
            title: string;
            /** Code */
            code: string;
            /** Message */
            message: string;
            /** Detail */
            detail: string;
            /** At */
            at: string | null;
        };
        /** OrganizerMapStatus */
        OrganizerMapStatus: {
            /** Done */
            done: number;
            /** Stale */
            stale: number;
            /** Pending */
            pending: number;
            /** Total */
            total: number;
            /** Progress */
            progress: string;
        };
        /** OrganizerName */
        OrganizerName: {
            /** Name */
            name: string;
            /**
             * Kind
             * @enum {string}
             */
            kind: "人物" | "地点" | "物品" | "其他";
        };
        /**
         * OrganizerSettingsBody
         * @description 索引模型（`settings.write_organizer`）。`model` 空着 = 不指定、不整理；思考深度 `null` = 不指定（那一格不发）。
         */
        OrganizerSettingsBody: {
            /** Profileid */
            profileId?: string | null;
            /** Model */
            model?: string | null;
            /** Reasoningeffort */
            reasoningEffort?: ("low" | "medium" | "high" | "xhigh" | "max") | null;
        };
        /** OrganizerStatus */
        OrganizerStatus: {
            /** Modelconfigured */
            modelConfigured: boolean;
            modelStatus: components["schemas"]["ModelStatus"];
            /** Paused */
            paused: boolean;
            /** Running */
            running: boolean;
            blocked: components["schemas"]["OrganizerBlocked"] | null;
            /** Retryinseconds */
            retryInSeconds: number | null;
            /** Reason */
            reason: string | null;
            /** Chapters */
            chapters: number;
            /** Done */
            done: number;
            /** Stale */
            stale: number;
            /** Pending */
            pending: number;
            /** Failed */
            failed: number;
            /** Empty */
            empty: number;
            /** Progress */
            progress: string;
            current: components["schemas"]["OrganizerCurrent"] | null;
            /** Pendingchars */
            pendingChars: number;
            lastError: components["schemas"]["OrganizerLastError"] | null;
            threads: components["schemas"]["OrganizerThreadsStatus"];
            map: components["schemas"]["OrganizerMapStatus"];
        };
        /** OrganizerThread */
        OrganizerThread: {
            /** Text */
            text: string;
            /** Paragraph */
            paragraph: number;
        };
        /** OrganizerThreadsStatus */
        OrganizerThreadsStatus: {
            through: components["schemas"]["LedgerChapter"] | null;
            stoppedAt: components["schemas"]["LedgerStoppedAt"] | null;
            /** Open */
            open: number;
            /** Resolved */
            resolved: number;
            /** Progress */
            progress: string;
            lastError: components["schemas"]["LedgerError"] | null;
        };
        /**
         * OutlineBody
         * @description `PUT /chapters/{id}/outline`、`PUT /volumes/{id}/outline`：整格换掉章纲 / 卷纲。
         */
        OutlineBody: {
            /** Text */
            text: string;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["TextBase"] | null;
        };
        /** PackageDetail */
        PackageDetail: {
            /** Name */
            name: string;
            /** Title */
            title: string;
            /** Chaptercount */
            chapterCount: number | null;
            /** Wordcount */
            wordCount: number | null;
            /** Updatedat */
            updatedAt: string | null;
            backup: components["schemas"]["BackupStatus"];
        };
        /** PackageImported */
        PackageImported: {
            /** Imported */
            imported: boolean;
            /**
             * Generation
             * @description 导进开着的那一本以后的新代次（同切书加一；导进别的那本不加，是 null）。页面记下它，别的标签页手里的旧代次再写被挡下（单子 order-fix-readonly-import）。
             */
            generation?: number | null;
            /** @description 包里带着模型设置：几个档案、几个带密钥、领取码（单 34，先问作者、点了才加）；没带是 null。 */
            modelSettings: components["schemas"]["ImportedModelSettingsOffer"] | null;
        };
        /** PackageListResponse */
        PackageListResponse: {
            /** Packages */
            packages: string[];
            /** Current */
            current: string | null;
            /** Details */
            details: components["schemas"]["PackageDetail"][];
        };
        /** PackageNameBody */
        PackageNameBody: {
            /** Name */
            name: string;
        };
        /** PackageNameResponse */
        PackageNameResponse: {
            /** Name */
            name: string;
        };
        /** PackageSelectionResponse */
        PackageSelectionResponse: {
            /** Name */
            name: string;
            /** Generation */
            generation: number;
        };
        /**
         * PersonaActiveBody
         * @description 选用哪一个；`null` = 不用任何一个。
         */
        PersonaActiveBody: {
            /** Activeid */
            activeId: string | null;
        };
        /**
         * PersonaBody
         * @description 新建 / 编辑一个人设（`persona.checked_fields`）：名称、人设描述两格都给。前后空白去掉再核：空着、名称超上限 422 `invalid_persona`（合同 `settings.limits`；人设描述不设上限）。
         */
        PersonaBody: {
            /** Name */
            name: string;
            /** Description */
            description: string;
        };
        /**
         * PersonaCreatedResponse
         * @description 新建：同上，另带新建那一个的 `id`（不自动选用）。
         */
        PersonaCreatedResponse: {
            /** Enabled */
            enabled: boolean;
            /** Activeid */
            activeId: string | null;
            /** Personas */
            personas: components["schemas"]["PersonaItem"][];
            /** Rewritemodel */
            rewriteModel: string | null;
            rewriteModelStatus: components["schemas"]["ModelStatus"];
            /** Showoriginalwhilerewriting */
            showOriginalWhileRewriting: boolean;
            /** Id */
            id: string;
        };
        /** PersonaEnabledBody */
        PersonaEnabledBody: {
            /** Enabled */
            enabled: boolean;
        };
        /**
         * PersonaItem
         * @description 一个人设：名称、人设描述（作者自由填写；作者 11-12 改：~~性格 / 语气 / 口头禅 / 补充说明~~ 不分固定字段）。`updatedAt` 是最近一次新建 / 编辑那一刻
         *     （ISO，UTC）。
         */
        PersonaItem: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Description */
            description: string;
            /** Updatedat */
            updatedAt: string;
        };
        /**
         * PersonaModelBody
         * @description 改写用哪一个模型（作者 11-12 补，认法同 `PUT /settings/writer`）：档案 id + 模型名，或者限定名（`档案 id:模型名`）放在 `model`；`model` 空着 /
         *     `null` = 不指定，改写用这一轮的对话模型。
         */
        PersonaModelBody: {
            /** Profileid */
            profileId?: string | null;
            /** Model */
            model?: string | null;
        };
        /**
         * PersonaSettingsResponse
         * @description `GET /settings/personas` 和几样写入的回包：开关、选用哪一个（`null` = 没选；删掉正在用的那一个也变 `null`）、全部人设（按新建的先后）。
         */
        PersonaSettingsResponse: {
            /** Enabled */
            enabled: boolean;
            /** Activeid */
            activeId: string | null;
            /** Personas */
            personas: components["schemas"]["PersonaItem"][];
            /** Rewritemodel */
            rewriteModel: string | null;
            rewriteModelStatus: components["schemas"]["ModelStatus"];
            /** Showoriginalwhilerewriting */
            showOriginalWhileRewriting: boolean;
        };
        /**
         * PersonaShowOriginalBody
         * @description 「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：格名同 `GET /settings/personas` 回包里那一格。
         */
        PersonaShowOriginalBody: {
            /** Showoriginalwhilerewriting */
            showOriginalWhileRewriting: boolean;
        };
        /** PlanDeletionResponse */
        PlanDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** PlanNode */
        PlanNode: {
            /** Id */
            id: string;
            /** Lineid */
            lineId: string;
            /** Parentid */
            parentId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Body */
            body: string;
            /** Textrefs */
            textRefs: components["schemas"]["TextRef"][];
            /** Timepointid */
            timePointId: string | null;
            /**
             * Fieldvalues
             * @description 字段值（C2 B 步）：字段 id → 值，不随时间；字段在节点所在那条线的模板里。没填的格子没有键。
             */
            fieldValues: {
                [key: string]: string | string[] | null;
            };
        };
        /** PlanNodeBase */
        PlanNodeBase: {
            /** Title */
            title?: string | null;
            /** Body */
            body?: string | null;
            /** Timepointid */
            timePointId?: string | null;
            /** Fieldvalues */
            fieldValues?: {
                [key: string]: string | string[] | null;
            } | null;
        };
        /** PlanNodeCreate */
        PlanNodeCreate: {
            /** Id */
            id: string;
            /** Lineid */
            lineId: string;
            /** Parentid */
            parentId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /**
             * Body
             * @default
             */
            body: string;
            /** Timepointid */
            timePointId?: string | null;
            /**
             * Fieldvalues
             * @default {}
             */
            fieldValues: {
                [key: string]: string | string[] | null;
            };
        };
        /**
         * PlanNodeMove
         * @description `POST /plan-nodes/{id}/move`：挪到哪条线、哪个上级底下（null = 顶层）、排在哪个兄弟后面（null = 排第一个）。
         *
         *     三格都得给——`parentId` / `afterId` 是「可以是 null」，不是「可以不给」（fe 照这个形状写，CONTROL 10-06）。
         */
        PlanNodeMove: {
            /** Lineid */
            lineId: string;
            /** Parentid */
            parentId: string | null;
            /** Afterid */
            afterId: string | null;
        };
        /** PlanNodeOrder */
        PlanNodeOrder: {
            /** Parentid */
            parentId: string | null;
            /** Nodeids */
            nodeIds: string[];
        };
        /** PlanNodePatch */
        PlanNodePatch: {
            /** Title */
            title?: string | null;
            /** Body */
            body?: string | null;
            /** Timepointid */
            timePointId?: string | null;
            /** Fieldvalues */
            fieldValues?: {
                [key: string]: string | string[] | null;
            } | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["PlanNodeBase"] | null;
        };
        /** ProfileDeletedResponse */
        ProfileDeletedResponse: {
            /** Saved */
            saved: boolean;
            /** Reason */
            reason?: string | null;
        };
        /** ProviderEnabledBody */
        ProviderEnabledBody: {
            /** Enabled */
            enabled: boolean;
        };
        /** ProviderModelsResponse */
        ProviderModelsResponse: {
            /** Models */
            models?: string[];
            /** Error */
            error?: string | null;
            /** Reason */
            reason?: string | null;
        };
        /** ProviderProfileRenameBody */
        ProviderProfileRenameBody: {
            /** Name */
            name: string;
        };
        /** ProviderProfileView */
        ProviderProfileView: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Baseurl */
            baseUrl: string;
            apiKey: components["schemas"]["MaskedApiKey"];
            /** Enabledmodels */
            enabledModels: string[];
            /** Availablemodels */
            availableModels: string[];
            /** Keyless */
            keyless: boolean;
            /** Enabled */
            enabled: boolean;
            /**
             * Protocol
             * @enum {string}
             */
            protocol: "openai" | "anthropic" | "gemini";
            /** Contextwindows */
            contextWindows?: {
                [key: string]: number;
            } | null;
        };
        /** ProviderSettingsBody */
        ProviderSettingsBody: {
            /** Baseurl */
            baseUrl: string;
            /** Apikey */
            apiKey?: string | null;
            /** Enabledmodels */
            enabledModels?: string[];
            /** Profileid */
            profileId: string;
            /** Name */
            name?: string | null;
            /**
             * Keyless
             * @default false
             */
            keyless: boolean;
            /** Protocol */
            protocol?: ("openai" | "anthropic" | "gemini") | null;
        };
        /**
         * RejectVersionsResponse
         * @description 「舍弃全部」（`POST /change-items/{id}/reject-versions`）：拒了几条、拒的是哪几条（按第几版排）。一条都没拒是 0 和空表。
         */
        RejectVersionsResponse: {
            /** Count */
            count: number;
            /** Items */
            items: components["schemas"]["ChangeItemView"][];
        };
        /** Relation */
        Relation: {
            /** Description */
            description: string;
            /** Snapshots */
            snapshots: {
                [key: string]: string;
            };
            /** Existsfrom */
            existsFrom: string | null;
            /** Existsuntil */
            existsUntil: string | null;
            /**
             * Fieldvalues
             * @description 卡上的字段值（C2）：字段 id → {时间点 id → 值}，空串键是「最初那一份」。按某一刻读，每个字段各自取那一刻之前（含）最近的一次。
             */
            fieldValues: {
                [key: string]: {
                    [key: string]: string | string[] | null;
                };
            };
            /** Id */
            id: string;
            /** Aid */
            aId: string;
            /** Bid */
            bId: string;
            /**
             * Type
             * @description 分类名（卡上的小标签，如「人物关系」）；空串 = 未分类。
             */
            type: string;
            /**
             * Value
             * @description 关系线上的字（如「怀疑」）；空串 = 线上不写字。
             */
            value: string;
            /** Directed */
            directed: boolean;
            /**
             * Aliases
             * @default []
             */
            aliases: string[];
        };
        /** RelationBase */
        RelationBase: {
            /** Aid */
            aId?: string | null;
            /** Bid */
            bId?: string | null;
            /** Type */
            type?: string | null;
            /** Value */
            value?: string | null;
            /** Directed */
            directed?: boolean | null;
            /** Aliases */
            aliases?: string[] | null;
        };
        /** RelationCreate */
        RelationCreate: {
            /** Id */
            id: string;
            /** Aid */
            aId: string;
            /** Bid */
            bId: string;
            /** Type */
            type: string;
            /**
             * Value
             * @default
             */
            value: string;
            /**
             * Directed
             * @default false
             */
            directed: boolean;
            /**
             * Description
             * @default
             */
            description: string;
            /** Fieldvalues */
            fieldValues?: {
                [key: string]: string | string[] | null;
            } | null;
        };
        /** RelationDeletionResponse */
        RelationDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** RelationPatch */
        RelationPatch: {
            /** Aid */
            aId?: string | null;
            /** Bid */
            bId?: string | null;
            /** Type */
            type?: string | null;
            /** Value */
            value?: string | null;
            /** Directed */
            directed?: boolean | null;
            /** Aliases */
            aliases?: string[] | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["RelationBase"] | null;
        };
        /**
         * ReplaceRow
         * @description 预览里的一行：一样东西的一格（一章的正文、一张卡的别名、一张卡某一刻的说明、一格任意值字段某一刻的值……）。
         */
        ReplaceRow: {
            /** Key */
            key: string;
            /**
             * Part
             * @enum {string}
             */
            part: "text" | "chapterTitle" | "chapterOutline" | "volume" | "planNode" | "concept" | "relation" | "material";
            /**
             * Kind
             * @enum {string}
             */
            kind: "chapter" | "volume" | "planNode" | "concept" | "relation" | "material";
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Path */
            path: string;
            /** Field */
            field: string;
            /** Timepointid */
            timePointId: string | null;
            /** Slotid */
            slotId: string | null;
            /** Slotname */
            slotName: string | null;
            /** Count */
            count: number;
            /** Snippets */
            snippets: components["schemas"]["ReplaceSnippet"][];
            /** Locked */
            locked: boolean;
            /** Skipreason */
            skipReason: ("chapter_title_invalid" | "title_blank" | "alias_blank" | "alias_duplicate") | null;
        };
        /** ReplaceRowRef */
        ReplaceRowRef: {
            /** Key */
            key: string;
            /**
             * Part
             * @enum {string}
             */
            part: "text" | "chapterTitle" | "chapterOutline" | "volume" | "planNode" | "concept" | "relation" | "material";
            /**
             * Kind
             * @enum {string}
             */
            kind: "chapter" | "volume" | "planNode" | "concept" | "relation" | "material";
            /** Id */
            id: string;
            /** Title */
            title: string;
            /** Field */
            field: string;
            /** Timepointid */
            timePointId: string | null;
            /** Slotid */
            slotId: string | null;
        };
        /** ReplaceSnippet */
        ReplaceSnippet: {
            /** Before */
            before: string;
            /** Match */
            match: string;
            /** After */
            after: string;
        };
        /**
         * RestoreBody
         * @description `POST /packages/restore`（书架上「从备份恢复」）：备份文件夹里哪一份（子文件夹名、文件名，同 `GET /packages/backups` 回的），恢复成叫什么的新书
         *     （不带后缀，同新建作品）。
         */
        RestoreBody: {
            /** Folder */
            folder: string;
            /** File */
            file: string;
            /** Name */
            name: string;
        };
        /** RestoreRemovedResponse */
        RestoreRemovedResponse: {
            /** Revision */
            revision: number;
            restored: components["schemas"]["RestoredRows"];
        };
        /** RestoreStructureResponse */
        RestoreStructureResponse: {
            /** Revision */
            revision: number;
            /** Restored */
            restored: components["schemas"]["ChapterStructure"] | components["schemas"]["BeatStructure"];
        };
        /** RestoredBeat */
        RestoredBeat: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            range: components["schemas"]["BeatTextRange"] | null;
            /** Color */
            color: string;
            /** Tailfollowing */
            tailFollowing: boolean;
            /** Chapterid */
            chapterId: string;
        };
        /** RestoredExistence */
        RestoredExistence: {
            /**
             * Cardkind
             * @enum {string}
             */
            cardKind: "concept" | "relation";
            /** Id */
            id: string;
            fields: components["schemas"]["RestoredExistenceFields"];
        };
        /** RestoredExistenceFields */
        RestoredExistenceFields: {
            /** Existsfrom */
            existsFrom?: string | null;
            /** Existsuntil */
            existsUntil?: string | null;
        };
        /** RestoredFieldValue */
        RestoredFieldValue: {
            /** Cardid */
            cardId: string;
            /**
             * Cardkind
             * @enum {string}
             */
            cardKind: "concept" | "relation";
            /** Fieldid */
            fieldId: string;
            /**
             * Timepointid
             * @description 空串 = 最初那一份。
             */
            timePointId: string;
            /** Value */
            value: string | string[] | null;
        };
        /** RestoredRows */
        RestoredRows: {
            /** Timenodes */
            timeNodes: components["schemas"]["TimeNode"][];
            /** Plannodes */
            planNodes: components["schemas"]["PlanNode"][];
            /** Concepts */
            concepts: components["schemas"]["Concept"][];
            /** Relations */
            relations: components["schemas"]["Relation"][];
            /** Chapters */
            chapters: components["schemas"]["Chapter"][];
            /** Beats */
            beats: components["schemas"]["RestoredBeat"][];
            /** Textrefs */
            textRefs: components["schemas"]["RestoredTextRef"][];
            /** Snapshots */
            snapshots: components["schemas"]["RestoredSnapshot"][];
            /** Timelinks */
            timeLinks: components["schemas"]["RestoredTimeLink"][];
            /** Existence */
            existence: components["schemas"]["RestoredExistence"][];
            /** Fieldvalues */
            fieldValues: components["schemas"]["RestoredFieldValue"][];
        };
        /** RestoredSnapshot */
        RestoredSnapshot: {
            /** Cardid */
            cardId: string;
            /**
             * Cardkind
             * @enum {string}
             */
            cardKind: "concept" | "relation";
            /** Timepointid */
            timePointId: string | null;
            /** Text */
            text: string;
        };
        /** RestoredTextRef */
        RestoredTextRef: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            from: components["schemas"]["NarrativePoint-Output"];
            to: components["schemas"]["NarrativePoint-Output"];
            /** Timepointid */
            timePointId: string | null;
            /** Nodeid */
            nodeId: string;
        };
        /** RestoredTimeLink */
        RestoredTimeLink: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "planNode" | "textRef" | "chapter";
            /** Id */
            id: string;
            /** Timepointid */
            timePointId: string | null;
        };
        /** Revision */
        Revision: {
            /** Id */
            id: string;
            /** At */
            at: string;
            /** Source */
            source: string;
            /** Summary */
            summary: string;
            /** Bookmark */
            bookmark: string | null;
        };
        /** RevisionResponse */
        RevisionResponse: {
            /** Revision */
            revision: number;
        };
        /**
         * SamplePackageResponse
         * @description `POST /packages/sample`（书架上「打开示例书」，EXP-BATCH46 第 2 条）：作品文件夹里那本示例书的盘上名字（带后缀，拿去
         *     `POST /packages/select`）。
         */
        SamplePackageResponse: {
            /** Name */
            name: string;
            /**
             * Created
             * @description 这一次新造的是真；作品文件夹里已经有同名的那一本、原样回它（不覆盖、不另造）是假。
             */
            created: boolean;
        };
        /**
         * SearchGroup
         * @description `hits` 里挨着的一类（单子 FINDWRITE 第 1 节）。
         */
        SearchGroup: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "chapter" | "volume" | "planNode" | "concept" | "relation" | "material" | "line" | "timeNode" | "writingRule" | "note";
            /**
             * Count
             * @description 这一类在 `hits` 里列了几条（挨着排，次序同 `groups`）。
             */
            count: number;
            /**
             * More
             * @description 这一类还有几条没列（每一类最多列 `limit` 条）；0 是列全了。
             */
            more: number;
        };
        /**
         * SearchHit
         * @description 一条命中：哪一张（`kind` + `id`）、哪一格（`field`，字段值那一条另有 `fieldId` / `fieldName`）、哪一刻（`timePointId`）。
         */
        SearchHit: {
            /**
             * Kind
             * @description 命中的是哪一类。单子 SEARCHALL（EXP-BATCH46 第 3 条）起多四类：`line`（故事线）、`timeNode`（时间轴的时间点和文件夹）、`writingRule`（写作守则）、`note`（笔记），类名同前端卡的类名。
             * @enum {string}
             */
            kind: "chapter" | "volume" | "planNode" | "concept" | "relation" | "material" | "line" | "timeNode" | "writingRule" | "note";
            /** Id */
            id: string;
            /**
             * Title
             * @description 这一条叫什么。守则、笔记没有单独的名字，是正文第一行不空的那一行。
             */
            title: string;
            /**
             * Path
             * @description 上面几层，「 / 」隔开、最后是自己；没有上一层是空串。章是「卷 / 章」，计划节点是「线 / 上层节点… / 自己」，时间轴、笔记是所在的文件夹一层层往下再到自己。
             */
            path: string;
            /**
             * Field
             * @description 命中的那一格，每一域的取值和次序见 `backend/search.py` 的 `SEARCH_FIELDS`。单子 be-search 起多四种：设定卡 / 关系卡的 `aliases`（别名，几个用「、」连成一条）、`fieldValue`（分类字段表里的一格值），关系卡的 `value`（关系的值），计划节点的 `fieldValue`（所在那条线节点模板里的一格值）。SEARCHALL 起：故事线 `title` / `description`（作用描述）、时间轴 `title` / `description`、写作守则 `text`、笔记 `body`。
             */
            field: string;
            /**
             * Timepointid
             * @description 哪一刻。快照、卡的字段值在某一刻那一份是那一刻的 id；卡的字段值最初那一份、计划节点的字段值（不随时间）和别的格子是 null。
             */
            timePointId: string | null;
            /** Count */
            count: number;
            /** Excerpt */
            excerpt: string;
            /**
             * Match
             * @description 第一处中的那几个字，照那一格里的原样（名字、别名两边不看空白，中的可能是「吉冈 枫」）。前端点过去时拿它在那一格里找、滚过去、亮一下。
             */
            match: string;
            /**
             * Fieldid
             * @description `field` 是 `fieldValue` 时是哪一格字段（模板里的字段 id，改名不变）；别的命中不带这一格。
             */
            fieldId?: string | null;
            /**
             * Fieldname
             * @description `field` 是 `fieldValue` 时那一格字段的名字（搜的那一刻模板里的）；别的命中不带这一格。单选 / 多选按选项文字搜，`excerpt` 截的也是选项文字。
             */
            fieldName?: string | null;
        };
        /** SearchResults */
        SearchResults: {
            /** Query */
            query: string;
            /**
             * Truncated
             * @description 有没有哪一类没列全（`groups` 里有 `more` 大于 0 的）。
             */
            truncated: boolean;
            /**
             * Hits
             * @description 一类挨着一类：有名字、别名对得上的那几类在前，再是别的，两段里各按 `backend/search.py` 的 `SEARCH_FIELDS` 次序；一类里名字对得上的在前。每一类最多 `limit` 条。
             */
            hits: components["schemas"]["SearchHit"][];
            /** Groups */
            groups: components["schemas"]["SearchGroup"][];
        };
        /** SettingsSavedResponse */
        SettingsSavedResponse: {
            /** Saved */
            saved: boolean;
        };
        /** SkillDetailResponse */
        SkillDetailResponse: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Description */
            description: string;
            /** Body */
            body: string;
            /** Files */
            files: string[];
        };
        /** SkillEnabledBody */
        SkillEnabledBody: {
            /** Enabled */
            enabled: boolean;
        };
        /** SkillListResponse */
        SkillListResponse: {
            /** Root */
            root: string;
            /** Rootexists */
            rootExists: boolean;
            /** Skills */
            skills: components["schemas"]["SkillSummary"][];
        };
        /**
         * SkillSummary
         * @description 技能清单上的一项（`docs/skills-design.md` §5）。
         */
        SkillSummary: {
            /** Id */
            id: string;
            /** Name */
            name: string;
            /** Description */
            description: string;
            /**
             * Source
             * @enum {string}
             */
            source: "file" | "builtin" | "managed";
            /** Folder */
            folder: string | null;
            /** Enabled */
            enabled: boolean;
            /**
             * Mode
             * @enum {string}
             */
            mode: "on-demand" | "always";
            /** Error */
            error: string | null;
            /** Managein */
            manageIn: "writing-rules" | null;
            /** Rulecount */
            ruleCount: number | null;
        };
        /** SkippedVolume */
        SkippedVolume: {
            /** Line */
            line: number;
            /** Title */
            title: string;
        };
        /** StoryLine */
        StoryLine: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Color */
            color: string;
            /**
             * Description
             * @description 作用描述：这条线管什么（C2 B 步）；空串 = 没写。
             */
            description: string;
            /**
             * Fields
             * @description 节点模板（C2 B 步）：线上每个计划节点按它填字段值，有先后。
             */
            fields: components["schemas"]["FieldDef"][];
        };
        /** StoryLineBase */
        StoryLineBase: {
            /** Title */
            title?: string | null;
            /** Color */
            color?: string | null;
            /** Description */
            description?: string | null;
        };
        /** StoryLineCreate */
        StoryLineCreate: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Color */
            color: string;
            /**
             * Description
             * @default
             */
            description: string;
            /**
             * Fields
             * @default []
             */
            fields: components["schemas"]["FieldDefBody"][];
        };
        /**
         * StoryLineDeleteImpact
         * @description Only cascaded rows: beats belong to chapters, and threads only have chapter focus.
         */
        StoryLineDeleteImpact: {
            /** Textrefs */
            textRefs: number;
            /** Plannodes */
            planNodes: number;
        };
        /** StoryLineFieldsBody */
        StoryLineFieldsBody: {
            /** Fields */
            fields: components["schemas"]["FieldDefBody"][];
        };
        /**
         * StoryLineFieldsImpact
         * @description 把故事线的节点模板换成给的那一份，会清掉哪些节点上的值（确认框用，C2 B 步）。只列有值的字段 / 选项。
         */
        StoryLineFieldsImpact: {
            /**
             * Nodes
             * @description 会被清掉值的节点一共几个（同一个节点几格都要清只算一个）。
             */
            nodes: number;
            /** Fields */
            fields: components["schemas"]["NodeFieldImpactField"][];
            /** Options */
            options: components["schemas"]["NodeFieldImpactOption"][];
        };
        /** StoryLineOrder */
        StoryLineOrder: {
            /** Lineids */
            lineIds: string[];
        };
        /** StoryLinePatch */
        StoryLinePatch: {
            /** Title */
            title?: string | null;
            /** Color */
            color?: string | null;
            /** Description */
            description?: string | null;
            /** Fields */
            fields?: components["schemas"]["FieldDefBody"][] | null;
            /** Dropvalues */
            dropValues?: boolean | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["StoryLineBase"] | null;
        };
        /**
         * StructureAlreadyModified
         * @description 撤回拆 / 合时书在那之后被动过（`POST /chapters/structure-undo` 的 409，EXP-BATCH10 单 29）：一笔不写。`detail` 是原因那几句
         *     （「chapter structure changed」「chapter missing: …」之类，给日志看，前端不读）。
         */
        StructureAlreadyModified: {
            /**
             * Error
             * @constant
             */
            error: "already_modified";
            /** Detail */
            detail: string[];
        };
        /** TextBase */
        TextBase: {
            /** Text */
            text: string;
        };
        /** TextRef */
        TextRef: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            from: components["schemas"]["NarrativePoint-Output"];
            to: components["schemas"]["NarrativePoint-Output"];
            /** Timepointid */
            timePointId: string | null;
        };
        /** TextRefBase */
        TextRefBase: {
            from?: components["schemas"]["NarrativePoint-Input"] | null;
            to?: components["schemas"]["NarrativePoint-Input"] | null;
            /** Timepointid */
            timePointId?: string | null;
        };
        /** TextRefCreate */
        TextRefCreate: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            from: components["schemas"]["NarrativePoint-Input"];
            to: components["schemas"]["NarrativePoint-Input"];
            /** Timepointid */
            timePointId?: string | null;
        };
        /**
         * TextRefDeletionResponse
         * @description 删一段对应正文：带 `?tombstone=1`（采纳「删对应正文」）才有墓碑 id，撤回照它放回原位。
         */
        TextRefDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** TextRefOrder */
        TextRefOrder: {
            /** Textrefids */
            textRefIds: string[];
        };
        /** TextRefPatch */
        TextRefPatch: {
            from?: components["schemas"]["NarrativePoint-Input"] | null;
            to?: components["schemas"]["NarrativePoint-Input"] | null;
            /** Timepointid */
            timePointId?: string | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["TextRefBase"] | null;
        };
        /** TextRefRow */
        TextRefRow: {
            /** Id */
            id: string;
            /** Nodeid */
            nodeId: string;
            /** Position */
            position: number;
            /** Fromchapterid */
            fromChapterId: string;
            /** Frombeatid */
            fromBeatId: string | null;
            /** Tochapterid */
            toChapterId: string;
            /** Tobeatid */
            toBeatId: string | null;
            /** Timepointid */
            timePointId: string | null;
        };
        /**
         * ThreadDeletedRefusal
         * @description 往一条已删除的对话里接着说（`POST /agent/chat`，409）：先在「协作对话管理」里撤回删除。
         */
        ThreadDeletedRefusal: {
            /**
             * Error
             * @constant
             */
            error: "thread_deleted";
            /** Detail */
            detail: string;
        };
        /** ThreadEntry */
        ThreadEntry: {
            /** Id */
            id: string;
            /**
             * Role
             * @enum {string}
             */
            role: "author" | "assistant";
            /**
             * Kind
             * @enum {string}
             */
            kind: "note" | "candidate" | "analysis";
            /** Text */
            text: string;
        };
        /**
         * ThreadLength
         * @description 这条对话现在多长（`GET /agent/threads/{thread_id}/length`，单 33 第一步 ②，`context_length.thread_length`）。
         *
         *     压缩只按能压的那几轮判断（作者 11-14「只计算可压缩的轮次内容，固定使用的token不要算在压缩的判断里」，单子 order-compaction-fix）：`tokens` 是上次
         *     摘要之后、重发的那几轮，三条线的基数是窗口里留给历史的空间；提示看 `suggestCompress`。
         */
        ThreadLength: {
            /**
             * Tokens
             * @description 能压的那几轮一共多大：上次摘要之后、重发的历史（瘦身、指针之后），乘过校准。三条线都拿它比。
             */
            tokens: number;
            /**
             * Source
             * @description reported 校准用的真数有（最近那一轮第一次请求服务商报了）；estimated 按字估、没校准。
             * @enum {string}
             */
            source: "reported" | "estimated";
            /**
             * Estimatedtokens
             * @description tokens 没乘校准的那一份（按字估）。
             */
            estimatedTokens: number;
            /**
             * Calibration
             * @description 校准：最近那一轮第一次请求的真数 ÷ 按字估的那一次整份；没真数是 1。
             */
            calibration: number;
            /**
             * Roundtokens
             * @description 重发的历史里每一轮多大（发出去的那几轮、按先后，瘦身、指针之后；压过的，第一轮里带着摘要），乘过校准。
             */
            roundTokens: number[];
            /**
             * Requesttokens
             * @description 下一轮第一次请求大约多大（固定那一截 + 重发的历史，乘过校准）。只给看，不拿它判断。
             */
            requestTokens: number;
            /**
             * Fixedtokens
             * @description 每次请求固定要带的那一截（系统提示、工具说明、技能、开场上下文、作者那一句），乘过校准；这条对话还没记过就按这一刻估。
             */
            fixedTokens: number;
            /**
             * Historyspace
             * @description 窗口里留给历史的空间：limit − fixedTokens（不小于 0）。三条线的基数。
             */
            historySpace: number;
            /**
             * Limit
             * @description 模型能接多长（token）。
             */
            limit: number;
            /**
             * Limitsource
             * @description limit 是哪来的：setting / table / default（128k）/ learned。
             * @enum {string}
             */
            limitSource: "setting" | "table" | "default" | "learned";
            /** @description 三条线（token）：提示 / 自动 / 控制，基数是 historySpace（compaction.lines_for）。 */
            lines: components["schemas"]["ChatLines"];
            /**
             * Compressiblerounds
             * @description 现在按控制线切会压掉几轮（compaction.choose_cut）；0 = 没什么可压。
             */
            compressibleRounds: number;
            /**
             * Suggestcompress
             * @description 该不该提示「这条对话已经很长了」：tokens 过提示线、compressibleRounds > 0、不是 tightWindow。
             */
            suggestCompress: boolean;
            /** @description 留给历史的空间不到窗口的 20% 时是那一份说明，否则 null。这时不提示压缩。 */
            tightWindow: components["schemas"]["TightWindow"] | null;
            /** @description 压缩的状态：在不在压、正在用的那一份摘要、最近一次试的结果。 */
            compaction: components["schemas"]["CompactionState"];
        };
        /**
         * ThreadSourceView
         * @description 外部对话从哪个 AI 工具来（`thread_source`，MCP 那一路开的对话；设计 docs/ai-decide/design-mcp.md 4.3，MCP 第一步 1b）：客户端自报的名字和版本，
         *     只拿来显示（「来自 Claude Code」），规范也说不许拿它做安全判断。没报是 null。有这一格的就是外部对话：网页上只能看，不能接着聊（作者 11-26 定第 9 条）。
         */
        ThreadSourceView: {
            /** Clientname */
            clientName?: string | null;
            /** Clientversion */
            clientVersion?: string | null;
        };
        /**
         * ThreadStatusRefusal
         * @description 要换的状态跟它现在的对不上（409）：`detail` 是给作者的那一句。
         */
        ThreadStatusRefusal: {
            /**
             * Error
             * @constant
             */
            error: "wrong_status";
            /** Detail */
            detail: string;
        };
        /**
         * ThreadSummaryView
         * @description 摘要只读能看（`GET /agent/threads/{thread_id}/summary`）：两块，和重发时那一段的全文。
         */
        ThreadSummaryView: {
            /** Summaryid */
            summaryId: string;
            /** Firstround */
            firstRound: number;
            /** Lastround */
            lastRound: number;
            /** Lastroundid */
            lastRoundId: string;
            /**
             * Reason
             * @description 为什么压的：auto 过了自动线 / manual 作者点的 / too_long 一轮因为太长失败。
             * @enum {string}
             */
            reason: "auto" | "manual" | "too_long";
            /** Createdat */
            createdAt: string;
            /**
             * Model
             * @description 压的那一下用的模型名（服务商回包里说的）；不知道是 null。
             */
            model: string | null;
            /**
             * Inputtokens
             * @description 压的那一下用了多少（同每轮气泡底下那一行）；服务商没报是 null。
             */
            inputTokens: number | null;
            /** Outputtokens */
            outputTokens: number | null;
            /** Cachereadtokens */
            cacheReadTokens: number | null;
            /**
             * Programblock
             * @description 程序写的那一块：作者原话逐字、读过什么、提议现读、方向 / 交接单 / 全自动。
             */
            programBlock: string;
            /**
             * Aiblock
             * @description AI 归纳的那一块。
             */
            aiBlock: string;
            /**
             * Text
             * @description 重发时放进留下的第一轮里的那一段全文（开头那一行、两块）。
             */
            text: string;
        };
        /**
         * TightWindow
         * @description 固定那一截快把窗口占满了（留给对话的空间不到窗口的 20%，单子 order-compaction-fix 第 4 条）：前端出「留给对话的空间很少」那一句、
         *     「前往设置」。`limit_source` 是 learned 时是请求超长后自动调低的。
         */
        TightWindow: {
            /**
             * Limit
             * @description 模型能接多长（token）。
             */
            limit: number;
            /**
             * Fixed
             * @description 每次请求固定要带的那一截（token）：系统提示、工具说明、技能、开场上下文、作者那一句。
             */
            fixed: number;
            /**
             * Limitsource
             * @description limit 是哪来的：setting / table / default（128k）/ learned。
             * @enum {string}
             */
            limitSource: "setting" | "table" | "default" | "learned";
        };
        /** TimeNode */
        TimeNode: {
            /** Id */
            id: string;
            /** Parentid */
            parentId: string | null;
            /** Position */
            position: number;
            /**
             * Kind
             * @enum {string}
             */
            kind: "point" | "folder";
            /** Title */
            title: string;
            /** Description */
            description: string;
        };
        /** TimeNodeBase */
        TimeNodeBase: {
            /** Title */
            title?: string | null;
            /** Description */
            description?: string | null;
        };
        /** TimeNodeCreate */
        TimeNodeCreate: {
            /** Id */
            id: string;
            /** Parentid */
            parentId?: string | null;
            /** Position */
            position: number;
            /** Kind */
            kind: string;
            /** Title */
            title: string;
            /**
             * Description
             * @default
             */
            description: string;
        };
        /** TimeNodeLocation */
        TimeNodeLocation: {
            /** Parentid */
            parentId: string | null;
            /** Orderedsiblingids */
            orderedSiblingIds: string[];
            /** Confirminverted */
            confirmInverted?: string[] | null;
        };
        /**
         * TimeNodeLocationImpact
         * @description `GET /time-nodes/{node_id}/location-impact`：照这一份最终先后挪以后在场区间会颠倒的卡，不会颠倒是空的。
         */
        TimeNodeLocationImpact: {
            /** Invertedcards */
            invertedCards: components["schemas"]["InvertedCard"][];
        };
        /** TimeNodePatch */
        TimeNodePatch: {
            /** Title */
            title?: string | null;
            /** Description */
            description?: string | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["TimeNodeBase"] | null;
        };
        /**
         * TimeNodeRegroup
         * @description 把解散的分组放回去（H 单，撤回 AI 提议的「解散分组」，`timeline.regroup_folder`）：分组原来在哪一层（`parentId`，null = 最上层）、
         *     第几个（`position`）、名字、说明，原来里面按先后的那几个（`childIds`）。前端照采纳记录 `timeFolderDissolve` 那几格原样发。
         */
        TimeNodeRegroup: {
            /** Parentid */
            parentId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Description */
            description: string;
            /** Childids */
            childIds: string[];
        };
        /**
         * TimelineCarried
         * @description 那一次删除连带删掉的一类：几样、叫什么（最多列几个名字）。
         */
        TimelineCarried: {
            /** Kind */
            kind: string;
            /** Count */
            count: number;
            /** Names */
            names: string[];
        };
        /**
         * TimelineDeletion
         * @description 时间线上的一次删除（一块墓碑）。`restorable` / `why`：现在拿不拿得回、拿不回的一句人话；`restored_at`：已经拿回过。
         */
        TimelineDeletion: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "deletion";
            /** At */
            at: string;
            /** Tombstoneid */
            tombstoneId: string;
            /** Kind */
            kind: string;
            /** Title */
            title: string;
            /** Carried */
            carried: components["schemas"]["TimelineCarried"][];
            /**
             * By
             * @enum {string}
             */
            by: "author" | "proposal";
            proposal: components["schemas"]["TimelineProposal"] | null;
            /** Restorable */
            restorable: boolean;
            /** Why */
            why: string | null;
            /** Restoredat */
            restoredAt: string | null;
            /** Dependson */
            dependsOn: components["schemas"]["TimelineDependency"][];
            /**
             * Batchid
             * @description 一批删除合成的那一条（`kind` 是 `batch`）：批号，「拿回」走 `POST /deletions/{batchId}/restore`；单个删除是 null。
             */
            batchId?: string | null;
            /**
             * Deleted
             * @description 一批删除合成的那一条（`kind` 是 `batch`）：这一批自己删的每一类（几样、头几个名字），先后同 `title`；`carried` 只放连带删掉的。单个删除是 null（删的就是 `title` 那一样）。
             */
            deleted?: components["schemas"]["TimelineCarried"][] | null;
        };
        /**
         * TimelineDependency
         * @description 拿回这一条之前得先拿回的另一块墓碑（依赖也被删了，CONTROL 11-11 补）：作者勾上、先拿回它。
         */
        TimelineDependency: {
            /** Tombstoneid */
            tombstoneId: string;
            /** Kind */
            kind: string;
            /** Title */
            title: string;
            /** Restorable */
            restorable: boolean;
        };
        /**
         * TimelineProposal
         * @description AI 提议、作者采纳的那一次删除：提议卡（拿回走卡上的「撤回」）、哪一条对话（点开协作对话管理里那一条）。
         */
        TimelineProposal: {
            /** Itemid */
            itemId: string;
            /** Threadid */
            threadId: string | null;
            /** Threadtitle */
            threadTitle: string | null;
        };
        /**
         * TimelineSnapshot
         * @description 时间线上的一份存档（同 `GET /history` 的一行）。
         */
        TimelineSnapshot: {
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "snapshot";
            /** At */
            at: string;
            version: components["schemas"]["HistoryListEntry"];
        };
        /** TitleBase */
        TitleBase: {
            /** Title */
            title: string;
        };
        /**
         * TodayWords
         * @description `GET /today-words`（CHAPTERSTATE 第 2 节）：今天是哪一天（这台机器的本地日历，`YYYY-MM-DD`）、今天的起点（全书正文字数，今天还没改过这本书是
         *     `null`）、此刻存下的全书字数。「今日 +N」= 全书字数 − 起点，前端拿自己手上那一份（含还没存下去的草稿）现减。
         */
        TodayWords: {
            /** Day */
            day: string;
            /** Baseline */
            baseline: number | null;
            /** Total */
            total: number;
        };
        /** TombstoneView */
        TombstoneView: {
            /** Id */
            id: string;
            /** Kind */
            kind: string;
            /** Targetid */
            targetId: string;
            /** Createdat */
            createdAt: string;
            /** Payload */
            payload: {
                [key: string]: unknown;
            };
        };
        /**
         * TombstonedDeletionResponse
         * @description 带 `?tombstone=1` 删的那几条（单 31 第一步 ①：故事线、资料、笔记、守则）：同 `TombstonedRevisionResponse`。
         */
        TombstonedDeletionResponse: {
            /** Revision */
            revision: number;
            /** Deleted */
            deleted: string[];
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /**
         * TombstonedRevisionResponse
         * @description 带 `?tombstone=1` 删的那几条（单 31 第一步 ①：卷、解散时间段、卡的某一刻）：删之前记下的那一块墓碑，拿回走通用口子；不带是空。
         */
        TombstonedRevisionResponse: {
            /** Revision */
            revision: number;
            /** Tombstoneid */
            tombstoneId?: string | null;
        };
        /** TxtImportResponse */
        TxtImportResponse: {
            /** Revision */
            revision: number;
            /**
             * Volumes
             * @description 这一次真建了几卷（书里已有「未分卷」的章、这一次不建卷时是 0）。
             */
            volumes: number;
            /** Chapters */
            chapters: number;
        };
        /**
         * TxtPreviewResponse
         * @description 拆好的卷章照导进去以后的样子摆好（`txt_import.place_in_book`，T2，`contracts/txt-import-placement.json`）：第一卷之前的章已经放进
         *     第一卷；书里已有「未分卷」的章时这一次不建卷，`volumes` 是空的、稿子里的卷标题在 `skippedVolumes`。
         */
        TxtPreviewResponse: {
            /** Texthash */
            textHash: string;
            /** Volumes */
            volumes: {
                [key: string]: unknown;
            }[];
            /** Chapters */
            chapters: {
                [key: string]: unknown;
            }[];
            /** Rejected */
            rejected: {
                [key: string]: unknown;
            }[];
            /**
             * Skippedvolumes
             * @description 稿子里认出来、但这一次不建的卷（书里已有「未分卷」的章）；没有是 []。
             */
            skippedVolumes: components["schemas"]["SkippedVolume"][];
        };
        /**
         * UndoBody
         * @description 卡上「撤回」那一路（`POST /change-items/{id}/undo`）可选体：撤回挪时间点时若采纳之后又有别的卡改成了撤回会颠倒、作者在确认框里点了仍然挪，带确认过会颠倒的卡 id。
         */
        UndoBody: {
            /**
             * Confirminverted
             * @description 撤回挪时间点（第 5 批，CONTROL 11-05 FSTRUCT-Q1）：作者在确认框里认了撤回时会颠倒的那几张卡的 id；未带时仅当会颠倒的卡恰好等于采纳记录里的 swapped 才自动对调回去。
             */
            confirmInverted?: string[] | null;
        };
        /**
         * UndoCheck
         * @description 这一条现在撤不撤得回（`GET /change-items/{id}/undo-check`，只问不写）。`canUndo`：true 撤得回；false 撤不回——`code` / `why` 同真点「撤回」时回的
         *     那一句，`reasons` 是哪几样变了、`plain` 是它们说成的一句人话（`tombstone.plain_reasons`）；`null` 是这一类不归后端撤回（`not_on_backend`），
         *     照卡上原来那一路。
         */
        UndoCheck: {
            /** Canundo */
            canUndo: boolean | null;
            /** Code */
            code: string | null;
            /** Why */
            why: string | null;
            /** Reasons */
            reasons: string[];
            /** Plain */
            plain: string | null;
            /**
             * Batchid
             * @description 这一条是哪一趟一起采纳的（「撤回这一批」认它，单子 order-batch-delete-be）；不在哪一批是 null。
             */
            batchId?: string | null;
            /**
             * Batchsize
             * @description 那一批一共几条；不在哪一批是 0。
             * @default 0
             */
            batchSize: number;
        };
        /**
         * UndoResponse
         * @description `POST /change-items/{id}/undo`：判 → 打「撤回变更前」的点 → 写回 → 条目回到待处理，一趟做完。
         */
        UndoResponse: {
            /**
             * Outcome
             * @enum {string}
             */
            outcome: "reverted" | "refused";
            /**
             * Code
             * @description 没撤回成时是哪一种；撤回成了是 null。
             */
            code: ("missing" | "not_adopted" | "no_application" | "not_on_backend" | "modified" | "locked" | "readonly" | "migration_busy" | "package_switched" | "no_point" | "write_failed" | "record_failed") | null;
            /**
             * Why
             * @description 没撤回成时给作者看的那一句；撤回成了是 null。
             */
            why: string | null;
            /** @description 这一条现在的样子（撤回成了就是回到待处理那一份）；提议不见了是 null。 */
            item: components["schemas"]["ChangeItemView"] | null;
            /**
             * Revision
             * @description 走完以后作品的 revision。
             */
            revision: number;
            /**
             * Historyversionid
             * @description 打的「撤回变更前」那个历史点；没走到写回那一步是 null。
             */
            historyVersionId: string | null;
        };
        /**
         * UpdateResult
         * @description 最近一次升级的结果（本地更新包自动升级，`backend/updater.py` 写在 `data/update-result.json`）：``upgraded`` 升级成功 / ``rolled_back``
         *     没成功、已回到旧版本 / ``unused`` update 文件夹里的包没用上；从哪个版本（``fromVersion``）到哪个版本（``toVersion``）、为什么、什么时候、作者看过没有。
         */
        UpdateResult: {
            /**
             * Kind
             * @enum {string}
             */
            kind: "upgraded" | "rolled_back" | "unused";
            /** Fromversion */
            fromVersion: string | null;
            /** Toversion */
            toVersion: string | null;
            /** Reason */
            reason: string | null;
            /** At */
            at: string | null;
            /** Seen */
            seen: boolean;
        };
        /**
         * UpdateSeenResponse
         * @description `POST /update/seen`：记成看过了；没有结果可记时 ``seen`` 是 ``false``（什么都没写）。
         */
        UpdateSeenResponse: {
            /** Seen */
            seen: boolean;
        };
        /**
         * UpdateStatus
         * @description `GET /update/status`：最近一次升级的结果，没有（从没升级过、开发时）是 ``null``。
         */
        UpdateStatus: {
            result: components["schemas"]["UpdateResult"] | null;
        };
        /** UsageBook */
        UsageBook: {
            /** Name */
            name: string;
            /** Title */
            title: string;
            /** Month */
            month: string;
            /**
             * Unreadable
             * @description 这一本的协作库读不出来：`rows` 是空的，那一行说读不出来。
             */
            unreadable: boolean;
            /** Rows */
            rows: components["schemas"]["UsageModelRow"][];
        };
        /** UsageBookName */
        UsageBookName: {
            /**
             * Name
             * @description 作品文件夹里的名字（带 .navelstar），同 `GET /packages`。
             */
            name: string;
            /**
             * Title
             * @description 先给文件夹名去掉后缀；真书名在 `GET /usage/book` 回来时换上。
             */
            title: string;
        };
        /** UsageBooks */
        UsageBooks: {
            /**
             * Month
             * @description 这台机器本地日历上的这个月（YYYY-MM），页面缺省选它。
             */
            month: string;
            /** Books */
            books: components["schemas"]["UsageBookName"][];
        };
        /** UsageCell */
        UsageCell: {
            /**
             * Total
             * @description 服务商回了的那几轮加起来。
             */
            total: number;
            /**
             * Unknownrounds
             * @description 几轮服务商没回这一格（不知道，没当 0 加）。
             */
            unknownRounds: number;
        };
        /** UsageModelRow */
        UsageModelRow: {
            /**
             * Model
             * @description 模型名（同气泡底下那个）；空串是不知道用的哪个模型（很早的旧轮次）。
             */
            model: string;
            /**
             * Rounds
             * @description 几轮：一轮对话、一次写正文 / 改写 / 起标题 / 压缩 / 替身 / 整理各算一轮。
             */
            rounds: number;
            /**
             * Unrecordedrounds
             * @description 其中几轮四样 token 服务商一样都没回（没有记录）。
             */
            unrecordedRounds: number;
            /** @description 输入（服务商报的总数，含缓存读、缓存写的那部分）。 */
            inputTokens: components["schemas"]["UsageCell"];
            outputTokens: components["schemas"]["UsageCell"];
            cacheReadTokens: components["schemas"]["UsageCell"];
            cacheWriteTokens: components["schemas"]["UsageCell"];
            /**
             * Kinds
             * @description 几轮各是哪一步：chat / writer / persona / title / compaction / auto_step / organizer。
             */
            kinds: {
                [key: string]: number;
            };
        };
        /** UsagePriceBody */
        UsagePriceBody: {
            /** Model */
            model: string;
            price?: components["schemas"]["UsagePriceInput"] | null;
        };
        /** UsagePriceEntry */
        UsagePriceEntry: {
            /**
             * Input
             * @description 每百万 token 的单价；空着是没填。
             */
            input: number | null;
            /** Output */
            output: number | null;
            /** Cacheread */
            cacheRead: number | null;
            /** Cachewrite */
            cacheWrite: number | null;
            /**
             * Currency
             * @description 货币，作者自己写的（USD、CNY、¥……），空串是没写。
             */
            currency: string;
            /** Model */
            model: string;
        };
        /** UsagePriceInput */
        UsagePriceInput: {
            /** Input */
            input?: number | null;
            /** Output */
            output?: number | null;
            /** Cacheread */
            cacheRead?: number | null;
            /** Cachewrite */
            cacheWrite?: number | null;
            /**
             * Currency
             * @default
             */
            currency: string;
        };
        /** UsagePrices */
        UsagePrices: {
            /** Prices */
            prices: components["schemas"]["UsagePriceEntry"][];
        };
        /** ValidationError */
        ValidationError: {
            /** Location */
            loc: (string | number)[];
            /** Message */
            msg: string;
            /** Error Type */
            type: string;
            /** Input */
            input?: unknown;
            /** Context */
            ctx?: Record<string, never>;
        };
        /** Volume */
        Volume: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
            /** Outline */
            outline: string;
        };
        /** VolumeCreate */
        VolumeCreate: {
            /** Id */
            id: string;
            /** Position */
            position: number;
            /** Title */
            title: string;
        };
        /** VolumeOrder */
        VolumeOrder: {
            /** Volumeids */
            volumeIds: string[];
        };
        /** VolumePatch */
        VolumePatch: {
            /** Title */
            title: string;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["TitleBase"] | null;
        };
        /**
         * WordExtractResponse
         * @description `POST /import/manuscript/extract`：Word 文档读成的纯文本（一段一行），接着走 TXT 那条路预览、导入。
         *
         *     `format` 是按**文件内容**认出来的（`word_import.py`）：金山 WPS 的 .wps 和 .doc 是同一个格式，这里也是 `doc`。
         */
        WordExtractResponse: {
            /** Text */
            text: string;
            /** Filename */
            filename: string;
            /**
             * Format
             * @enum {string}
             */
            format: "docx" | "doc";
        };
        /** Work */
        Work: {
            /** Title */
            title: string;
            /** Packagename */
            packageName: string;
            /** Revision */
            revision: number;
            /** Volumes */
            volumes: components["schemas"]["Volume"][];
            /** Chapters */
            chapters: components["schemas"]["Chapter"][];
            /** Timenodes */
            timeNodes: components["schemas"]["TimeNode"][];
            /** Lines */
            lines: components["schemas"]["StoryLine"][];
            /** Nodes */
            nodes: components["schemas"]["PlanNode"][];
            /** Concepts */
            concepts: components["schemas"]["Concept"][];
            /** Relations */
            relations: components["schemas"]["Relation"][];
            /**
             * Cardcategories
             * @description 设定卡的分类清单：概念那一串在前、关系那一串在后，各按作者排的先后；卡上用到的分类都在里面。
             */
            cardCategories: components["schemas"]["CardCategory"][];
            /** Materials */
            materials: components["schemas"]["Material"][];
            /**
             * Notes
             * @description 笔记，最后改过的排最前（同一刻改的，后建的在前）。
             */
            notes: components["schemas"]["Note"][];
            /**
             * Notefolders
             * @description 笔记文件夹，上层在前、下层紧跟在它后面；同一层按名字（数字按数值、先不分大小写、中文按码位），同名的先建的在前。
             */
            noteFolders: components["schemas"]["NoteFolder"][];
            /**
             * Writingrules
             * @default []
             */
            writingRules: components["schemas"]["WritingRule"][];
            /**
             * Locks
             * @description 作者落的显式锁，只放显式的（作者点上的那一把）。此刻锁没锁（有效锁）= 自己有，或者任一祖先有；前端照 `contracts/effective-locks-golden.json` 那一份对拍用例自己算。
             */
            locks: components["schemas"]["LockRef"][];
            /** Revisions */
            revisions: components["schemas"]["Revision"][];
            /** Context */
            context: components["schemas"]["ContextItem"][];
            /** Candidates */
            candidates: components["schemas"]["CandidateVersion"][];
            /** Analysis */
            analysis: components["schemas"]["AnalysisPoint"][];
            /** Thread */
            thread: components["schemas"]["ThreadEntry"][];
        };
        /** WorkPatch */
        WorkPatch: {
            /** Title */
            title: string;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。 */
            base?: components["schemas"]["TitleBase"] | null;
        };
        /**
         * WorkRevisionResponse
         * @description `GET /work/revision`（推送那一头，设计 docs/ai-decide/design-mcp.md 第四节）：书现在的 revision、开着的书的代次。页面断线重连、切回前台时比一次，变了才整本重读。
         */
        WorkRevisionResponse: {
            /** Revision */
            revision: number;
            /** Generation */
            generation: number;
        };
        /** WorksRootBody */
        WorksRootBody: {
            /** Worksroot */
            worksRoot: string;
        };
        /** WorksRootResponse */
        WorksRootResponse: {
            /** Worksroot */
            worksRoot: string;
            /** Effective */
            effective: string;
            /**
             * Source
             * @enum {string}
             */
            source: "env" | "settings" | "default";
            /** Exists */
            exists: boolean;
            /** Defaultpackagecount */
            defaultPackageCount: number;
        };
        /**
         * WriterSettingsBody
         * @description 正文模型（`settings.write_writer`）。`model` 空着 = 不指定（交接写正文时用这一轮的对话模型）；思考深度 `null` = 不指定（那一格不发）。
         */
        WriterSettingsBody: {
            /** Profileid */
            profileId?: string | null;
            /** Model */
            model?: string | null;
            /** Reasoningeffort */
            reasoningEffort?: ("low" | "medium" | "high" | "xhigh" | "max") | null;
        };
        /** WritingRule */
        WritingRule: {
            /** Id */
            id: string;
            /** Text */
            text: string;
            /** Enabled */
            enabled: boolean;
            /** Createdat */
            createdAt: string;
            /** Updatedat */
            updatedAt: string;
            /** Sourcechangeitemid */
            sourceChangeItemId: string | null;
            /** Scope */
            scope: string[];
        };
        /** WritingRuleBase */
        WritingRuleBase: {
            /** Text */
            text?: string | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Scope */
            scope?: string[] | null;
        };
        /**
         * WritingRuleCreate
         * @description 建一条写作守则。~~启用、时间都由后端记~~：撤回 AI 提议的「删守则」要一样不少地放回（F 单，作者 10-15）——同启用、同建的时间、
         *     同最后改的时间（守则按建的时间排，记成现在它就跑到最后去了）。所以多三格可选的 `enabled` / `createdAt` / `updatedAt`，**只有撤回
         *     删守则时前端带**（照 `NoteCreate`）；不给照旧是启用、现在。
         */
        WritingRuleCreate: {
            /** Text */
            text: string;
            /** Id */
            id?: string | null;
            /** Sourcechangeitemid */
            sourceChangeItemId?: string | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Createdat */
            createdAt?: string | null;
            /** Updatedat */
            updatedAt?: string | null;
            /** Scope */
            scope?: string[] | null;
        };
        /**
         * WritingRulePatch
         * @description 改守则的正文 / 启用。`updatedAt`（F 单）：**只有撤回 AI 提议的「改守则一格」时前端带**，连最后修改时间一起写回去（照 `NotePatch`）；
         *     不给照旧是现在。
         */
        WritingRulePatch: {
            /** Text */
            text?: string | null;
            /** Enabled */
            enabled?: boolean | null;
            /** Updatedat */
            updatedAt?: string | null;
            /** Scope */
            scope?: string[] | null;
            /** @description 这一笔是从哪一份改来的（BASECHECK，合同 contracts/base-check.json）：键是这一笔写的那几格，值是改之前的原值。库里已经不是那一份（规整了再比）、来的值也不等于库里那一份 → 409 base_changed，一个字不写。不带 = 不比。`updatedAt` 不收底稿。 */
            base?: components["schemas"]["WritingRuleBase"] | null;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    search_current_work_search_get: {
        parameters: {
            query?: {
                q?: string;
                limit?: number;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SearchResults"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_book_replace_preview_book_replace_preview_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BookReplaceQuery"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BookReplacePreview"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_book_replace_book_replace_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BookReplaceBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BookReplaceResult"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BookReplaceStale"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_book_replace_undo_book_replace__replace_id__undo_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                replace_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BookReplaceUndone"];
                };
            };
            /** @description Not Found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BookReplaceMissing"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BookReplaceMissing"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_current_manuscript_export_manuscript_get: {
        parameters: {
            query?: {
                package?: string | null;
                format?: "txt" | "docx";
                files?: "one" | "chapters";
                scope?: "all" | "volumes" | "range";
                volumes?: string[] | null;
                start?: number | null;
                end?: number | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_current_package_packages_export_get: {
        parameters: {
            query?: {
                package?: string | null;
                collab?: boolean;
                deletedCollab?: boolean;
                history?: boolean;
                index?: boolean;
                modelSettings?: boolean;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    export_current_package_parts_packages_export_parts_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ExportParts"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    prepare_data_export_data_migration_export_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DataExportPrepared"];
                };
            };
        };
    };
    download_data_export_data_migration_export__token__get: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                token: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    stage_data_import_data_migration_import_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DataImportSummary"];
                };
            };
        };
    };
    commit_data_import_data_migration_import__token__post: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                token: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DataImported"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    cancel_data_import_data_migration_import__token__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                token: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DataImportCancelled"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_packages_route_packages_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PackageListResponse"];
                };
            };
        };
    };
    create_package_route_packages_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PackageNameBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PackageNameResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    open_sample_package_route_packages_sample_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SamplePackageResponse"];
                };
            };
        };
    };
    list_backups_route_packages_backups_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupListResponse"];
                };
            };
        };
    };
    backup_copy_route_packages_backups_copy_get: {
        parameters: {
            query: {
                folder: string;
                file: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupCopyFacts"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    restore_backup_route_packages_restore_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RestoreBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PackageNameResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    select_package_route_packages_select_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PackageNameBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PackageSelectionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_current_package_packages_import_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PackageImported"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    add_imported_model_settings_route_packages_import_model_settings_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ModelSettingsTokenBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ImportedModelSettingsAdded"];
                };
            };
            /** @description Not Found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModelSettingsExpired"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    preview_manuscript_import_manuscript_preview_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ManuscriptPreviewBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TxtPreviewResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    extract_manuscript_import_manuscript_extract_post: {
        parameters: {
            query?: {
                filename?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WordExtractResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    import_manuscript_route_import_manuscript_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ManuscriptImportBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TxtImportResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_works_root_settings_works_root_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WorksRootResponse"];
                };
            };
        };
    };
    put_works_root_settings_works_root_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WorksRootBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WorksRootResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_backup_root_settings_backup_root_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupRootResponse"];
                };
            };
        };
    };
    put_backup_root_settings_backup_root_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BackupRootBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupRootResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    run_backups_route_backups_run_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BackupRunResponse"];
                };
            };
        };
    };
    get_model_settings_settings_model_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModelSettingsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_provider_settings_settings_provider_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProviderSettingsBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SettingsSavedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    set_provider_enabled_settings_provider_profiles__profile_id__enabled_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                profile_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProviderEnabledBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SettingsSavedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    set_provider_context_window_settings_provider_profiles__profile_id__context_window_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                profile_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ContextWindowBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SettingsSavedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_provider_profile_settings_provider_profiles__profile_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                profile_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProfileDeletedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    rename_provider_profile_settings_provider_profiles__profile_id__patch: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                profile_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProviderProfileRenameBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SettingsSavedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_provider_models_settings_provider_models_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ProviderSettingsBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ProviderModelsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_agent_settings_settings_agent_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AgentSettingsBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SettingsSavedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_organizer_settings_settings_organizer_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OrganizerSettingsBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SettingsSavedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_writer_settings_settings_writer_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WriterSettingsBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SettingsSavedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_mcp_connection_settings_mcp_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["McpConnectionResponse"];
                };
            };
        };
    };
    post_mcp_key_settings_mcp_key_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["McpConnectionResponse"];
                };
            };
        };
    };
    put_mcp_confirm_settings_mcp_confirm_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["McpConfirmBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["McpConnectionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_personas_settings_personas_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaSettingsResponse"];
                };
            };
        };
    };
    post_persona_settings_personas_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PersonaBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaCreatedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_personas_enabled_settings_personas_enabled_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PersonaEnabledBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaSettingsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_personas_active_settings_personas_active_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PersonaActiveBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaSettingsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_personas_model_settings_personas_model_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PersonaModelBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaSettingsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_personas_show_original_settings_personas_show_original_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PersonaShowOriginalBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaSettingsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_persona_settings_personas__persona_id__put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                persona_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PersonaBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaSettingsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_persona_route_settings_personas__persona_id__delete: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                persona_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PersonaSettingsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_skills_skills_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SkillListResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_skill_skills__skill_id__get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                skill_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SkillDetailResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_skill_enabled_skills__skill_id__enabled_put: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                skill_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["SkillEnabledBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SkillSummary"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    usage_books_usage_books_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UsageBooks"];
                };
            };
        };
    };
    usage_book_usage_book_get: {
        parameters: {
            query: {
                name: string;
                month?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UsageBook"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_usage_prices_usage_prices_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UsagePrices"];
                };
            };
        };
    };
    put_usage_price_usage_prices_put: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["UsagePriceBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UsagePrices"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_organizer_status_organizer_status_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OrganizerStatus"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_organizer_chapters_organizer_chapters_get: {
        parameters: {
            query?: {
                package?: string | null;
                from?: number | null;
                to?: number | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OrganizerChapters"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_organizer_names_organizer_names_get: {
        parameters: {
            query?: {
                package?: string | null;
                kind?: ("人物" | "地点" | "物品" | "其他") | null;
                q?: string | null;
                offset?: number;
                limit?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IndexedNameList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_organizer_name_organizer_names__name_id__get: {
        parameters: {
            query?: {
                package?: string | null;
                offset?: number;
                limit?: number;
            };
            header?: never;
            path: {
                name_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IndexedNameDetail"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_organizer_threads_organizer_threads_get: {
        parameters: {
            query?: {
                package?: string | null;
                status?: "open" | "resolved" | "all";
                before?: number | null;
                offset?: number;
                limit?: number;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LedgerThreadList"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_organizer_map_organizer_map_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BookMap"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_organizer_pause_organizer_pause_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OrganizerStatus"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_organizer_resume_organizer_resume_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OrganizerStatus"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_organizer_rebuild_organizer_rebuild_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OrganizerStatus"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_model_status_agent_model_status_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ModelStatusResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_agent_chat_agent_chat_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": unknown;
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ThreadDeletedRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_open_thread_agent_open_thread_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OpenThreadState"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_open_thread_agent_open_thread_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OpenThreadBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OpenThreadState"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_agent_threads_agent_threads_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentThreadSummary"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_mcp_refused_agent_mcp_refused_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["McpRefusedCall"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_thread_length_agent_threads__thread_id__length_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ThreadLength"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    compress_agent_thread_agent_threads__thread_id__compress_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CompactionStarted"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CompactionRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    undo_agent_thread_compress_agent_threads__thread_id__compress_undo_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CompactionUndone"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CompactionRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_thread_summary_agent_threads__thread_id__summary_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ThreadSummaryView"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_thread_agent_threads__thread_id__get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentThread"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_agent_thread_agent_threads__thread_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CollabDeleteResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_handoffs_agent_threads__thread_id__handoffs_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentHandoff"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    approve_external_handoff_agent_threads__thread_id__handoffs__handoff_id__approve_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                handoff_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["HandoffApproveBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentHandoff"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                handoff_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["HandoffPatchBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentHandoff"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    discard_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__discard_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                handoff_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentHandoff"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    restore_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__restore_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                handoff_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentHandoff"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    record_agent_handoff_agent_threads__thread_id__handoffs__handoff_id__record_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                handoff_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentHandoff"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_round_meta_agent_threads__thread_id__runs__run_id__meta_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                run_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentRoundMeta"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_auto_step_agent_threads__thread_id__auto_step_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AutoStepBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AutoStepResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
            /** @description Bad Gateway */
            502: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AutoStepFailure"];
                };
            };
        };
    };
    post_auto_step_stop_agent_threads__thread_id__auto_step_stop_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AutoStepStopBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AutoStepStopResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_run_settled_agent_threads__thread_id__runs__run_id__settled_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                run_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentRunSettled"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_agent_run_title_agent_threads__thread_id__runs__run_id__title_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                run_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AgentRunTitle"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_agent_round_agent_threads__thread_id__rounds__round_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                round_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CollabDeleteResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_debug_threads_agent_debug_threads_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DebugThreads"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_debug_rounds_agent_debug_rounds_get: {
        parameters: {
            query: {
                thread: string;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DebugRounds"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_debug_round_agent_debug_round_get: {
        parameters: {
            query: {
                id: string;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DebugRound"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    list_managed_agent_threads_agent_manage_threads_get: {
        parameters: {
            query?: {
                status?: ("shown" | "archived" | "deleted") | null;
                q?: string | null;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ManagedThreadSummary"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_managed_agent_thread_agent_manage_threads__thread_id__get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ManagedThread"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    archive_agent_thread_agent_manage_threads__thread_id__archive_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ManagedThreadSummary"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ThreadStatusRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    unarchive_agent_thread_agent_manage_threads__thread_id__unarchive_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ManagedThreadSummary"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ThreadStatusRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    restore_agent_thread_agent_manage_threads__thread_id__restore_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ManagedThreadSummary"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ThreadStatusRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    restore_agent_round_agent_manage_threads__thread_id__rounds__round_id__restore_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                thread_id: string;
                round_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ManagedThreadSummary"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ThreadStatusRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_history_get: {
        parameters: {
            query?: {
                /** @description Path to a .navelstar package */
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryListEntry"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_history_history_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["HistoryCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryVersion"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_timeline_history_timeline_get: {
        parameters: {
            query?: {
                show?: "all" | "deleted" | "manual";
                q?: string | null;
                /** @description 往前翻页：上一页回包的 nextBefore，原样带回（不透明的字串，不是时刻） */
                before?: string | null;
                limit?: number;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryTimeline"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_current_history_current_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryCurrent"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_compare_history_compare_get: {
        parameters: {
            query: {
                /** @description 一份的 id，或 current（现在的书） */
                from: string;
                /** @description 一份的 id，或 current。added = to 有、from 没有 */
                to: string;
                /** @description 按名字搜（子串，不分大小写）；单 31 第二步 ③ */
                q?: string | null;
                /** @description 只看这几种（可以给几次） */
                change?: ("added" | "deleted" | "changed")[] | null;
                /** @description 只看这几类（可以给几次） */
                kind?: ("work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule")[] | null;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryComparison"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_item_history_item_get: {
        parameters: {
            query: {
                kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
                /** @description 同 /history/compare 清单里那一条的 id */
                id: string;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryItemHistory"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_take_back_history__version_id__take_back_get: {
        parameters: {
            query: {
                kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
                /** @description 同 /history/compare 清单里那一条的 id */
                id: string;
                package?: string | null;
            };
            header?: never;
            path: {
                version_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryTakeBackPreview"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_history_take_back_history__version_id__take_back_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                version_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["HistoryTakeBackRequest"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryTakeBackResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_compare_entry_history_compare_entry_get: {
        parameters: {
            query: {
                /** @description 一份的 id，或 current */
                from: string;
                /** @description 一份的 id，或 current */
                to: string;
                kind: "work" | "chapter" | "volume" | "chapterOutline" | "beat" | "storyLine" | "planNode" | "timeNode" | "concept" | "relation" | "cardCategory" | "material" | "note" | "noteFolder" | "writingRule";
                id: string;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryChangeDetail"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    delete_history_history__version_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                version_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryDeletion"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_history_history__version_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                version_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["HistoryRename"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryVersion"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_history_restore_impact_history__version_id__restore_impact_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                version_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryRestoreImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_chapter_history_route_chapters__chapter_id__history_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterHistoryEntry"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_chapter_history_detail_route_chapters__chapter_id__history__version_id__get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
                version_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterHistoryDetail"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_chapter_take_back_history__version_id__chapters__chapter_id__take_back_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                version_id: string;
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterTakeBackResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_history_restore_history__version_id__restore_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                version_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HistoryRestoreResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_change_sets_change_sets_get: {
        parameters: {
            query?: {
                threadId?: string | null;
                includeDeleted?: boolean;
                includeItems?: boolean;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeSetView"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_change_set_items_change_sets__set_id__items_get: {
        parameters: {
            query?: {
                includeDeleted?: boolean;
                package?: string | null;
            };
            header?: never;
            path: {
                set_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeItemView"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_change_items_change_items_get: {
        parameters: {
            query?: {
                status?: ("pending" | "adopted" | "rejected" | "superseded" | "stale" | "reverted") | null;
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeItemView"][];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_change_item_change_items__item_id__get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeItemView"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_change_item_status_change_items__item_id__status_patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChangeStatusBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeItemView"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_change_item_revert_change_items__item_id__revert_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeItemView"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_change_item_reject_versions_change_items__item_id__reject_versions_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RejectVersionsResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_tombstone_tombstones__tombstone_id__get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                tombstone_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstoneView"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_restore_removed_change_items__item_id__restore_removed_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RestoreRemovedResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_deletion_impact_deletions_impact_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["DeletionImpactBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BatchDeletionImpactResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_deletions_deletions_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["DeletionBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BatchDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_deletion_batch_restore_deletions__batch_id__restore_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                batch_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BatchDeletionRestoreResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_tombstone_restore_tombstones__tombstone_id__restore_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                tombstone_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_restore_structure_change_items__item_id__restore_structure_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RestoreStructureResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_chapter_structure_undo_chapters_structure_undo_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterStructureUndoBody"] | components["schemas"]["ChapterSplitIntoNextUndoBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterStructureUndoResponse"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StructureAlreadyModified"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_change_items_adopt_change_items_adopt_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AdoptBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AdoptResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_change_item_batch_undo_change_items_batches__batch_id__undo_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                batch_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AdoptBatchUndoResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_change_item_undo_check_change_items__item_id__undo_check_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UndoCheck"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_change_item_undo_change_items__item_id__undo_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: {
            content: {
                "application/json": components["schemas"]["UndoBody"] | null;
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UndoResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_change_item_payload_change_items__item_id__payload_patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChangePayloadBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeItemView"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_change_item_payload_reset_change_items__item_id__payload_reset_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                item_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChangeItemView"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_work_work_get: {
        parameters: {
            query?: {
                /** @description Path to a .navelstar package */
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Work"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_work_work_patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WorkPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_today_words_today_words_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TodayWords"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_work_revision_work_revision_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WorkRevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_app_version_app_version_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AppVersionResponse"];
                };
            };
        };
    };
    get_app_changelog_app_changelog_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AppChangelogResponse"];
                };
            };
        };
    };
    get_update_status_update_status_get: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UpdateStatus"];
                };
            };
        };
    };
    post_update_seen_update_seen_post: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["UpdateSeenResponse"];
                };
            };
        };
    };
    get_ai_mode_ai_mode_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AiModeState"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_ai_mode_ai_mode_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["AiModeBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AiModeState"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_lock_toggle_locks_toggle_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["LockToggle"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LockToggleResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_concept_concepts_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ConceptCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_concept_concepts__concept_id__delete: {
        parameters: {
            query?: {
                tombstone?: number;
                package?: string | null;
            };
            header?: never;
            path: {
                concept_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ConceptDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_concept_concepts__concept_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                concept_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ConceptPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_concept_delete_impact_concepts__concept_id__delete_impact_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                concept_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ConceptDeleteImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_relation_relations_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RelationCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_relation_relations__relation_id__delete: {
        parameters: {
            query?: {
                tombstone?: number;
                package?: string | null;
            };
            header?: never;
            path: {
                relation_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RelationDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_relation_relations__relation_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                relation_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["RelationPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_card_categories_card_categories_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardCategories"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_card_category_card_categories_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CardCategoryCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardCategoryCreated"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_card_category_fields_impact_card_categories__category_id__fields_impact_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                category_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CardCategoryFieldsBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardCategoryFieldsImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_card_category_order_card_categories_order_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CardCategoryOrder"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_card_category_card_categories__category_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                category_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardCategoryDeleted"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_card_category_card_categories__category_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                category_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CardCategoryPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_card_category_delete_impact_card_categories__category_id__delete_impact_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                category_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardCategoryDeleteImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_card_text_cards__kind___card_id__text_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                kind: "concept" | "relation";
                card_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CardTextBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Not Found */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardTextTargetMissing"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_card_field_values_cards__kind___card_id__field_values_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                kind: "concept" | "relation";
                card_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CardFieldValuesBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_card_snapshot_cards__kind___card_id__snapshots__time_point_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                kind: "concept" | "relation";
                card_id: string;
                time_point_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstonedRevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_card_existence_impact_cards__kind___card_id__existence_impact_get: {
        parameters: {
            query?: {
                exists_from?: string | null;
                exists_until?: string | null;
                package?: string | null;
            };
            header?: never;
            path: {
                kind: "concept" | "relation";
                card_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardExistenceImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_card_existence_cards__kind___card_id__existence_patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                kind: "concept" | "relation";
                card_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["CardExistencePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_writing_rule_writing_rules_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WritingRuleCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_writing_rule_writing_rules__rule_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                rule_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstonedDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_writing_rule_writing_rules__rule_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                rule_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["WritingRulePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_material_materials_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MaterialCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_material_materials__material_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                material_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstonedDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_material_materials__material_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                material_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MaterialPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_material_order_materials_order_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["MaterialOrder"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_note_notes_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NoteCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_note_notes__note_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                note_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstonedDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_note_notes__note_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                note_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NotePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_note_location_notes__note_id__location_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                note_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NoteLocation"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_note_folder_note_folders_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NoteFolderCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_note_folder_note_folders__folder_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                folder_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["NoteFolderDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_note_folder_note_folders__folder_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                folder_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NoteFolderPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_note_folder_location_note_folders__folder_id__location_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                folder_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["NoteFolderLocation"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_volume_volumes_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["VolumeCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_volume_volumes__volume_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                merge?: number;
                tombstone?: number;
            };
            header?: never;
            path: {
                volume_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstonedRevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_volume_volumes__volume_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                volume_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["VolumePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_volume_order_volumes_order_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["VolumeOrder"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_chapter_chapters_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_chapter_merge_chapters_merge_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterMergeBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterStructureChange"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_chapter_split_chapters__chapter_id__split_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterSplitBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterStructureChange"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_chapter_split_into_next_chapters__chapter_id__split_into_next_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterSplitIntoNextBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterSplitIntoNextChange"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["NoNextChapter"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_beat_merge_beats_merge_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BeatMergeBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BeatStructureChange"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_beat_split_beats__beat_id__split_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                beat_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BeatSplitBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BeatStructureChange"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_chapter_delete_impact_chapters__chapter_id__delete_impact_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterDeleteImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_chapter_chapters__chapter_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ChapterCascadeDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_chapter_chapters__chapter_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_chapter_statuses_chapters_status_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterStatuses"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_chapter_location_chapters__chapter_id__location_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterLocation"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_chapter_text_chapters__chapter_id__text_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["ChapterTextBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_volume_outline_volumes__volume_id__outline_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                volume_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OutlineBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_chapter_outline_chapters__chapter_id__outline_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["OutlineBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_beat_chapters__chapter_id__beats_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BeatBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_beat_beats__beat_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                beat_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["BeatDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_beat_beats__beat_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                beat_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BeatPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_beat_order_chapters__chapter_id__beats_order_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BeatOrder"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_beat_ranges_chapters__chapter_id__beat_ranges_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                chapter_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["BeatRanges"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_story_line_story_lines_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["StoryLineCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_story_line_story_lines__line_id__delete: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                line_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstonedDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_story_line_story_lines__line_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                line_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["StoryLinePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_story_line_fields_impact_story_lines__line_id__fields_impact_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                line_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["StoryLineFieldsBody"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StoryLineFieldsImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_story_line_delete_impact_story_lines__line_id__delete_impact_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                line_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StoryLineDeleteImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_story_line_order_story_lines_order_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["StoryLineOrder"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_plan_node_plan_nodes_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PlanNodeCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_plan_node_plan_nodes__node_id__delete: {
        parameters: {
            query?: {
                tombstone?: number;
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PlanDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_plan_node_plan_nodes__node_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PlanNodePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_plan_node_move_plan_nodes__node_id__move_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PlanNodeMove"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_node_order_story_lines__line_id__node_order_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                line_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["PlanNodeOrder"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_text_ref_plan_nodes__node_id__text_refs_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TextRefCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_text_ref_text_refs__ref_id__delete: {
        parameters: {
            query?: {
                tombstone?: number;
                package?: string | null;
            };
            header?: never;
            path: {
                ref_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TextRefDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_text_ref_text_refs__ref_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                ref_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TextRefPatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_text_ref_order_plan_nodes__node_id__text_refs_order_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TextRefOrder"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_time_node_time_nodes_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TimeNodeCreate"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    remove_time_node_time_nodes__node_id__delete: {
        parameters: {
            query?: {
                tombstone?: number;
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CascadeDeletionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    patch_time_node_time_nodes__node_id__patch: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TimeNodePatch"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    put_time_node_location_time_nodes__node_id__location_put: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TimeNodeLocation"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Conflict */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CardExistenceInvertedRefusal"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_time_node_location_impact_time_nodes__node_id__location_impact_get: {
        parameters: {
            query: {
                orderedSiblingIds: string[];
                parentId?: string | null;
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TimeNodeLocationImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_time_node_dissolve_time_nodes__node_id__dissolve_post: {
        parameters: {
            query?: {
                package?: string | null;
                tombstone?: number;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TombstonedRevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    post_time_node_regroup_time_nodes__node_id__regroup_post: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": components["schemas"]["TimeNodeRegroup"];
            };
        };
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["RevisionResponse"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
    get_time_node_impact_time_nodes__node_id__delete_impact_get: {
        parameters: {
            query?: {
                package?: string | null;
            };
            header?: never;
            path: {
                node_id: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Successful Response */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeleteImpact"];
                };
            };
            /** @description Validation Error */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["HTTPValidationError"];
                };
            };
        };
    };
}
