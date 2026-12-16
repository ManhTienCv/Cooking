import { createHash } from 'node:crypto';
import * as recipeRepo from '../repos/recipeRepo.js';
import { processImageBase64 } from '../lib/processImage.js';
import type { RecipeWithAuthor } from '../types/recipe.js';

/** Bounded in-memory TTL cache chống spam lượt xem từ khách vãng lai (không ghi vào req.session) */
const MAX_GUEST_VIEW_KEYS = 5_000;
const GUEST_VIEW_TTL_MS = 25 * 60 * 1000; // 25 phút
const guestViewCache = new Map<string, number>();

function isDuplicateGuestView(recipeId: number, ip: string, userAgent: string): boolean {
  const now = Date.now();
  const fp = createHash('sha256')
    .update(`${ip || 'unknown'}|${userAgent || 'unknown'}`)
    .digest('hex')
    .slice(0, 24);
  const key = `${recipeId}:${fp}`;

  const existingExp = guestViewCache.get(key);
  if (existingExp !== undefined) {
    if (existingExp > now) {
      return true;
    }
    guestViewCache.delete(key);
  }

  if (guestViewCache.size >= MAX_GUEST_VIEW_KEYS) {
    for (const [k, exp] of guestViewCache) {
      if (exp <= now) guestViewCache.delete(k);
    }
    while (guestViewCache.size >= MAX_GUEST_VIEW_KEYS) {
      const oldest = guestViewCache.keys().next().value;
      if (oldest === undefined) break;
      guestViewCache.delete(oldest);
    }
  }

  guestViewCache.set(key, now + GUEST_VIEW_TTL_MS);
  return false;
}

// Lấy danh sách các công thức nấu ăn nổi bật có lượt xem hoặc đánh giá cao nhất
export async function getFeaturedRecipes(limitRaw: unknown) {
  const limit = Math.min(50, Math.max(1, Number(limitRaw) || 6));
  const recipes = await recipeRepo.getFeaturedRecipes(limit);
  return { recipes };
}

// Tìm kiếm công thức nấu ăn theo từ khóa tìm kiếm (q), danh mục (category) kèm theo phân trang và trạng thái lưu của người dùng hiện tại
export async function searchRecipes(query: {
  q?: unknown;
  category?: unknown;
  limit?: unknown;
  offset?: unknown;
  viewerId?: number | null;
}) {
  const search = query.q ? String(query.q).trim() || null : null;
  const category = query.category ? String(query.category) : null;
  const limit = Math.min(100, Math.max(1, Number(query.limit) || 12));
  const offset = Math.max(0, Number(query.offset) || 0);
  const viewerId = query.viewerId ?? null;

  const [recipes, total] = await Promise.all([
    viewerId
      ? recipeRepo.searchRecipesWithViewer(search, category, viewerId, limit, offset)
      : recipeRepo.searchRecipes(search, category, limit, offset),
    viewerId
      ? recipeRepo.countSearchRecipesWithViewer(search, category, viewerId)
      : recipeRepo.countSearchRecipes(search, category),
  ]);

  return { recipes, total, limit, offset };
}

// Lấy danh sách các công thức nấu ăn do chính người dùng hiện tại đã tạo/đăng tải
export async function getMyRecipes(userId: number, limitRaw: unknown, offsetRaw: unknown) {
  const limit = Math.min(100, Math.max(1, Number(limitRaw) || 20));
  const offset = Math.max(0, Number(offsetRaw) || 0);
  const [recipes, total] = await Promise.all([
    recipeRepo.getRecipesByAuthor(userId, limit, offset),
    recipeRepo.countRecipesByAuthor(userId),
  ]);
  return { recipes, total, limit, offset };
}

// Lấy danh sách các công thức nấu ăn mà người dùng hiện tại đã đánh dấu lưu lại
export async function getSavedRecipes(userId: number, limitRaw: unknown, offsetRaw: unknown) {
  const limit = Math.min(100, Math.max(1, Number(limitRaw) || 20));
  const offset = Math.max(0, Number(offsetRaw) || 0);
  const [recipes, total] = await Promise.all([
    recipeRepo.getSavedRecipesByUser(userId, limit, offset),
    recipeRepo.countSavedRecipesByUser(userId),
  ]);
  return { recipes, total, limit, offset };
}

// Tạo mới một công thức nấu ăn (kiểm tra tính hợp lệ của dữ liệu, chuyển đổi ảnh base64 và lưu vào DB ở trạng thái chờ duyệt)
export async function createRecipe(userId: number, body: Record<string, unknown>) {
  const title = String(body?.title ?? '').trim();
  const description = String(body?.description ?? '').trim() || null;
  const ingredients = String(body?.ingredients ?? '').trim();
  const instructions = String(body?.instructions ?? '').trim();
  const difficulty = String(body?.difficulty ?? 'Trung bình').trim() || 'Trung bình';
  const cookingTimeRaw = Number(body?.cooking_time);
  const servingsRaw = Number(body?.servings);
  const imageUrl = String(body?.image_url ?? '').trim() || null;
  const categoryId = Number(body?.category_id ?? 0);

  if (title.length < 3 || ingredients.length < 5 || instructions.length < 10 || !categoryId) {
    throw { status: 422, message: 'Dữ liệu công thức chưa hợp lệ.' };
  }

  const finalImageUrl = await processImageBase64(imageUrl || null, { folder: 'recipes' });

  const id = await recipeRepo.createRecipe({
    title,
    description,
    ingredients,
    instructions,
    difficulty,
    cookingTime: Number.isFinite(cookingTimeRaw) && cookingTimeRaw > 0 ? cookingTimeRaw : null,
    servings: Number.isFinite(servingsRaw) && servingsRaw > 0 ? servingsRaw : null,
    imageUrl: finalImageUrl,
    categoryId,
    authorId: userId,
  });

  if (!id) {
    throw { status: 400, message: 'Không thể tạo công thức.' };
  }

  return { id, status: 'pending' };
}

// Lưu hoặc hủy lưu một công thức nấu ăn (dành cho tính năng bookmark/yêu thích)
export async function toggleSaveRecipe(userId: number, recipeIdRaw: unknown) {
  const recipeId = Number(recipeIdRaw);
  if (!recipeId) {
    throw { status: 400, message: 'Mã công thức không hợp lệ' };
  }
  const saved = await recipeRepo.toggleSave(userId, recipeId);
  return { saved };
}

// Tìm kiếm công thức nấu ăn thông minh bằng nguyên liệu trong tủ lạnh: gợi ý các món có thể nấu dựa trên nguyên liệu người dùng nhập vào
export async function fridgeSearch(ingredientsRaw: unknown, limitRaw: unknown, offsetRaw: unknown): Promise<{ recipes: RecipeWithAuthor[]; total: number; limit: number; offset: number }> {
  const q = String(ingredientsRaw || '');
  const ingredients = q.split(',').map(i => i.trim()).filter(Boolean);
  const limit = Math.min(50, Math.max(1, Number(limitRaw) || 12));
  const offset = Math.max(0, Number(offsetRaw) || 0);

  const { rows, total } = await recipeRepo.searchRecipesByIngredients(ingredients, limit, offset);
  return { recipes: rows, total, limit, offset };
}

// Lấy thông tin chi tiết của một công thức nấu ăn cụ thể dựa trên ID, bao gồm cả trạng thái đã lưu hay chưa của người xem
export async function getRecipeDetail(idRaw: unknown, viewerId: number | null): Promise<{ recipe: RecipeWithAuthor; isSaved: boolean }> {
  const id = Number(idRaw);
  if (!id) {
    throw { status: 400, message: 'Mã không hợp lệ' };
  }
  const recipe = await recipeRepo.getRecipeById(id, viewerId);
  if (!recipe) {
    throw { status: 404, message: 'Không tìm thấy công thức.' };
  }
  let isSaved = false;
  if (viewerId) {
    isSaved = await recipeRepo.isSaved(viewerId, id);
  }
  return { recipe, isSaved };
}

// Tăng số lượt xem của công thức nấu ăn lên 1 đơn vị khi có người dùng truy cập vào xem chi tiết
export async function incrementRecipeViews(
  idRaw: unknown,
  userId: number | null,
  guestMeta?: { ip?: string; userAgent?: string }
) {
  const id = Number(idRaw);
  if (!id) {
    throw { status: 400, message: 'Mã không hợp lệ' };
  }
  if (!userId) {
    const ip = String(guestMeta?.ip ?? '');
    const ua = String(guestMeta?.userAgent ?? '');
    if (isDuplicateGuestView(id, ip, ua)) {
      return { incremented: false };
    }
  }
  const incremented = await recipeRepo.incrementViews(id, userId);
  return { incremented };
}

// Cập nhật thông tin chi tiết một công thức nấu ăn đã tồn tại (chỉ người tạo mới có quyền sửa đổi)
export async function updateRecipe(idRaw: unknown, userId: number, body: Record<string, unknown>) {
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Mã không hợp lệ' };

  const existing = await recipeRepo.getRecipeById(id, userId);
  if (!existing || existing.author_id !== userId) {
    throw { status: 403, message: 'Bạn không có quyền thực hiện thao tác này.' };
  }

  const title = body?.title !== undefined ? String(body.title).trim() : undefined;
  const description = body?.description !== undefined ? (String(body.description).trim() || null) : undefined;
  const ingredients = body?.ingredients !== undefined ? String(body.ingredients).trim() : undefined;
  const instructions = body?.instructions !== undefined ? String(body.instructions).trim() : undefined;
  const difficulty = body?.difficulty !== undefined ? String(body.difficulty).trim() : undefined;
  const cookingTimeRaw = body?.cooking_time !== undefined ? Number(body.cooking_time) : undefined;
  const servingsRaw = body?.servings !== undefined ? Number(body.servings) : undefined;
  const categoryId = body?.category_id !== undefined ? Number(body.category_id) : undefined;

  let imageUrl: string | null | undefined = undefined;
  if (body?.image_url) {
    imageUrl = await processImageBase64(String(body.image_url).trim(), { folder: 'recipes' });
  }

  const ok = await recipeRepo.updateRecipe(id, userId, {
    title,
    description,
    ingredients,
    instructions,
    difficulty,
    cookingTime: cookingTimeRaw !== undefined ? (Number.isFinite(cookingTimeRaw) && cookingTimeRaw > 0 ? cookingTimeRaw : null) : undefined,
    servings: servingsRaw !== undefined ? (Number.isFinite(servingsRaw) && servingsRaw > 0 ? servingsRaw : null) : undefined,
    imageUrl,
    categoryId,
  });

  if (!ok) {
    throw { status: 400, message: 'Không thể cập nhật công thức.' };
  }
  return { success: true };
}

// Xóa hoàn toàn một công thức nấu ăn khỏi hệ thống (chỉ người tạo mới có quyền xóa)
export async function deleteRecipe(idRaw: unknown, userId: number) {
  const id = Number(idRaw);
  if (!id) throw { status: 400, message: 'Mã không hợp lệ' };
  const recipe = await recipeRepo.getRecipeById(id, userId);
  if (!recipe || recipe.author_id !== userId) throw { status: 403, message: 'Bạn không có quyền thực hiện thao tác này.' };
  await recipeRepo.deleteRecipe(id);
  return { success: true };
}

/* ================================================================
 * Recipe Tagged Products (Gắn đồ bếp / nguyên liệu)
 * ================================================================ */

export async function getRecipeTaggedProducts(recipeIdRaw: unknown) {
  const recipeId = Number(recipeIdRaw);
  if (!recipeId) throw { status: 400, message: 'Mã công thức không hợp lệ' };
  const products = await recipeRepo.getRecipeTaggedProducts(recipeId);
  return { products };
}

export async function addRecipeTaggedProduct(
  recipeIdRaw: unknown,
  userId: number,
  productIdRaw: unknown,
  usageNote?: string | null
) {
  const recipeId = Number(recipeIdRaw);
  const productId = Number(productIdRaw);
  if (!recipeId || !productId) throw { status: 400, message: 'Thiếu mã công thức hoặc mã sản phẩm' };

  const recipe = await recipeRepo.getRecipeById(recipeId, userId);
  if (!recipe) throw { status: 404, message: 'Không tìm thấy công thức' };
  if (recipe.author_id !== userId) {
    throw { status: 403, message: 'Chỉ tác giả công thức mới có quyền gắn sản phẩm' };
  }

  const ok = await recipeRepo.addRecipeTaggedProduct(recipeId, productId, usageNote);
  return { success: ok };
}

export async function removeRecipeTaggedProduct(
  recipeIdRaw: unknown,
  userId: number,
  productIdRaw: unknown
) {
  const recipeId = Number(recipeIdRaw);
  const productId = Number(productIdRaw);
  if (!recipeId || !productId) throw { status: 400, message: 'Thiếu mã công thức hoặc mã sản phẩm' };

  const recipe = await recipeRepo.getRecipeById(recipeId, userId);
  if (!recipe) throw { status: 404, message: 'Không tìm thấy công thức' };
  if (recipe.author_id !== userId) {
    throw { status: 403, message: 'Chỉ tác giả công thức mới có quyền gỡ sản phẩm' };
  }

  const ok = await recipeRepo.removeRecipeTaggedProduct(recipeId, productId);
  return { success: ok };
}

