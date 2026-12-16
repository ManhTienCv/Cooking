import { randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Pool } from 'pg';
import {
  DEFAULT_BLOG_CATEGORIES,
  DEFAULT_RECIPE_CATEGORIES,
  slugify,
} from '../../data/defaultCategories.js';

const BCRYPT_COST = 12;
const SEED_MARKER = 'demo_seed_v3';
const STORE_AUTHOR_EMAIL = 'store@kitchencook.vn';

async function isSeedDone(pool: Pool): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM _app_migrations WHERE name = $1`,
    [SEED_MARKER],
  );
  return (res.rowCount ?? 0) > 0;
}

async function markSeedDone(pool: Pool): Promise<void> {
  await pool.query(
    `INSERT INTO _app_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING`,
    [SEED_MARKER],
  );
}

/**
 * Finds an existing author/store user ID without ever modifying existing accounts.
 * If the users table is empty (e.g. fresh production DB), inserts a dedicated
 * non-guessable system store account (`ON CONFLICT (email) DO NOTHING`).
 */
async function ensureStoreAuthorId(pool: Pool): Promise<number> {
  const existingUser = await pool.query<{ id: number }>(
    'SELECT id FROM users ORDER BY id ASC LIMIT 1',
  );
  if (existingUser.rows[0]?.id) {
    return Number(existingUser.rows[0].id);
  }

  const randomPassHash = await bcrypt.hash(randomBytes(32).toString('hex'), BCRYPT_COST);
  await pool.query(
    `INSERT INTO users (full_name, email, password_hash, bio)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (email) DO NOTHING`,
    [
      'KitchenCook Official',
      STORE_AUTHOR_EMAIL,
      randomPassHash,
      'Đội ngũ biên tập ẩm thực CookingBoy & Cửa hàng chính hãng KitchenCook.',
    ],
  );

  const created = await pool.query<{ id: number }>(
    'SELECT id FROM users WHERE email = $1 LIMIT 1',
    [STORE_AUTHOR_EMAIL],
  );
  if (!created.rows[0]?.id) {
    throw new Error('Could not resolve store author user ID for demo seed.');
  }
  return Number(created.rows[0].id);
}

async function ensureRecipeCategories(pool: Pool): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  for (const name of DEFAULT_RECIPE_CATEGORIES) {
    const slug = slugify(name);
    await pool.query(
      `INSERT INTO recipe_categories (name, slug)
       VALUES ($1, $2)
       ON CONFLICT (slug) DO NOTHING`,
      [name, slug],
    );
    const res = await pool.query<{ id: number }>(
      `SELECT id FROM recipe_categories WHERE slug = $1 LIMIT 1`,
      [slug],
    );
    if (res.rows[0]?.id) {
      map.set(slug, Number(res.rows[0].id));
    }
  }
  return map;
}

async function ensureBlogCategories(pool: Pool): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  for (const name of DEFAULT_BLOG_CATEGORIES) {
    const slug = slugify(name);
    await pool.query(
      `INSERT INTO blog_categories (name, slug)
       VALUES ($1, $2)
       ON CONFLICT (slug) DO NOTHING`,
      [name, slug],
    );
    const res = await pool.query<{ id: number }>(
      `SELECT id FROM blog_categories WHERE slug = $1 LIMIT 1`,
      [slug],
    );
    if (res.rows[0]?.id) {
      map.set(slug, Number(res.rows[0].id));
    }
  }
  return map;
}

/**
 * Idempotent demo content seeder:
 * - 12 approved Vietnamese & family recipes with real macros (calories/protein/carbs/fat)
 * - 8 approved blog posts across multiple culinary categories
 * - 12 KitchenCook equipment products across 4 categories + 3 featured combo bundles
 * - Recipe -> Shop tagged-product links
 *
 * Uses strictly verified local static assets in web/public/assets/images/ so images load fast
 * and never break on Vercel. Never modifies or overwrites existing Admin or User accounts.
 */
export async function seedDemoData(
  pool: Pool,
  options: { force?: boolean } = {},
): Promise<void> {
  if (!options.force && (await isSeedDone(pool))) {
    console.log('[db:seed] Demo seed v3 already applied — skipping (pass --force or DB_FORCE=1 to re-verify).');
    return;
  }

  const authorId = await ensureStoreAuthorId(pool);
  const recipeCats = await ensureRecipeCategories(pool);
  const blogCats = await ensureBlogCategories(pool);

  const pickRecipeCat = (name: string) =>
    recipeCats.get(slugify(name)) ?? [...recipeCats.values()][0]!;
  const pickBlogCat = (name: string) =>
    blogCats.get(slugify(name)) ?? [...blogCats.values()][0]!;

  // 1. 12 Approved Demo Recipes (idempotent check by title)
  const demoRecipes = [
    {
      key: 'pho-bo',
      title: 'Phở Bò Tái Chín Truyền Thống Hà Nội',
      description:
        'Nước dùng xương bò hầm trong veo, thơm mùi quế hồi thảo quả cùng thịt bò mềm ngọt chuẩn vị Bắc.',
      ingredients:
        '1.5kg xương ống bò\n500g thịt thăn bò & gầu bò\n500g bánh phở tươi\nQuế, hồi, thảo quả, gừng nướng, hành tây nướng\nHành lá, rau mùi, chanh, ớt tươi',
      instructions:
        '1. Chần xương ống bò 5 phút với gừng để khử mùi, rửa sạch rồi ninh nhỏ lửa 90 phút (hoặc 45 phút với nồi áp suất).\n2. Rang thơm quế, hồi, thảo quả và nướng cháy vỏ gừng, hành tây rồi cho vào túi lọc thả vào nồi nước dùng.\n3. Nêm nước mắm ngon, muối hạt, đường phèn cho thanh ngọt.\n4. Chần bánh phở, xếp thịt bò tái mỏng, hành lá, chan nước dùng sôi sùng sục và thưởng thức nóng.',
      difficulty: 'Trung bình',
      cookingTime: 90,
      servings: 4,
      imageUrl: '/assets/images/phobo.jpg',
      categoryId: pickRecipeCat('Món chính'),
      isFeatured: true,
      calories: 460,
      protein: 32,
      carbs: 54,
      fat: 12,
    },
    {
      key: 'banh-mi',
      title: 'Bánh Mì Thịt Nướng Sả Ớt Giòn Rụm',
      description:
        'Ổ bánh mì vỏ giòn nóng hổi kẹp thịt heo nướng sả ớt đậm đà, đồ chua giòn thanh và sốt bơ trứng béo nhẹ.',
      ingredients:
        '4 ổ bánh mì giòn\n400g thịt nạc vai heo thái lát mỏng\n2 cây sả băm, 2 tép tỏi, 1 quả ớt băm\n1 thìa mật ong, 2 thìa nước mắm, 1 thìa dầu hào\nĐồ chua củ cải cà rốt, dưa leo, rau mùi, sốt mayonnaise',
      instructions:
        '1. Ướp thịt nạc vai với sả, tỏi, ớt, mật ong, nước mắm và dầu hào trong 30 phút cho thấm vị.\n2. Làm nóng nồi chiên không dầu ở 190°C rồi nướng thịt 12 phút, trở mặt nướng thêm 5 phút cho xém cạnh thơm lừng.\n3. Làm nóng ổ bánh mì 2 phút cho vỏ giòn tan.\n4. Rạch bánh mì, phết sốt, xếp thịt nướng, dưa leo, đồ chua và rau mùi rồi thưởng thức ngay.',
      difficulty: 'Dễ',
      cookingTime: 25,
      servings: 4,
      imageUrl: '/assets/images/banhmi.jpg',
      categoryId: pickRecipeCat('Nhanh & Gọn'),
      isFeatured: true,
      calories: 490,
      protein: 26,
      carbs: 58,
      fat: 16,
    },
    {
      key: 'suon-kho',
      title: 'Sườn Non Kho Tiêu Trứng Cút Đưa Cơm',
      description:
        'Từng miếng sườn non mềm róc xương quyện sốt nước màu cánh gián sóng sánh cùng trứng cút bùi béo cay nhẹ tiêu đen.',
      ingredients:
        '600g sườn non chặt khúc vừa ăn\n15 quả trứng cút luộc bóc vỏ\n3 thìa nước mắm ngon, 2 thìa đường nâu, 1 thìa tiêu đen đập dập\n1 củ hành tím băm, 3 tép tỏi băm, 150ml nước dừa tươi',
      instructions:
        '1. Chần sườn non với nước sôi 3 phút cho sạch bọt, rửa lại và để ráo.\n2. Thắng 2 thìa đường trên chảo sâu lòng đến khi lên màu cánh gián, cho hành tỏi phi thơm rồi đảo săn sườn.\n3. Thêm nước mắm, nước dừa tươi và trứng cút, đun sôi rồi hạ lửa liu riu kho 25 phút.\n4. Khi nước sốt sánh lại, rắc tiêu đen đập dập và hành lá thái nhỏ, dùng nóng với cơm trắng.',
      difficulty: 'Dễ',
      cookingTime: 40,
      servings: 4,
      imageUrl: '/assets/images/monchinh.jpg',
      categoryId: pickRecipeCat('Bữa Tối'),
      isFeatured: true,
      calories: 520,
      protein: 34,
      carbs: 22,
      fat: 32,
    },
    {
      key: 'bit-tet',
      title: 'Bít Tết Thăn Ngoại Áp Chảo Bơ Tỏi Hương Thảo',
      description:
        'Thịt bò áp chảo trên chảo gang nguyên khối, lớp vỏ xém cạnh giòn nhẹ bên ngoài và chín hồng mọng nước bên trong.',
      ingredients:
        '300g thịt thăn ngoại bò (Ribeye/Striploin dày 2.5cm)\n30g bơ lạt\n3 tép tỏi đập dập, 2 nhánh hương thảo tươi\nMuối biển hạt to, tiêu đen xay thô, dầu ô liu',
      instructions:
        '1. Thấm thật khô miếng thịt ở nhiệt độ phòng 20 phút, rắc đều muối biển và tiêu đen hai mặt.\n2. Làm nóng chảo gang đến khi bốc khói nhẹ, cho 1 thìa dầu chịu nhiệt rồi áp chảo mỗi mặt 2 phút.\n3. Hạ lửa vừa, thêm bơ lạt, tỏi đập dập và hương thảo, rưới bơ nóng liên tục lên mặt thịt trong 1 phút.\n4. Cho thịt nghỉ trên thớt gỗ 5 phút trước khi thái lát để giữ trọn nước ngọt.',
      difficulty: 'Dễ',
      cookingTime: 20,
      servings: 2,
      imageUrl: '/assets/images/vietnam1.jpg',
      categoryId: pickRecipeCat('Món chính'),
      isFeatured: true,
      calories: 540,
      protein: 44,
      carbs: 4,
      fat: 38,
    },
    {
      key: 'goi-cuon',
      title: 'Gỏi Cuốn Tôm Thịt Chấm Tương Đậu Phộng',
      description:
        'Món khai vị thanh mát với tôm sú ngọt thịt, ba chỉ luộc mềm, bún tươi và rau sống cuốn chặt tay, chấm sốt tương đậu phộng béo bùi.',
      ingredients:
        '300g tôm sú tươi\n300g thịt ba chỉ heo\n250g bún tươi, 1 xấp bánh tráng mỏng\nXà lách, hẹ lá, tía tô, giá đỗ, dưa leo\nTương đen, bơ đậu phộng, tỏi ớt băm, lạc rang giã dập',
      instructions:
        '1. Luộc thịt ba chỉ với chút muối và hành tím trong 20 phút, vớt ra ngâm nước đá rồi thái lát mỏng.\n2. Luộc tôm sú 3 phút đến khi đỏ hồng, bóc vỏ chẻ đôi theo chiều dọc.\n3. Phi thơm tỏi, hòa tan tương đen, bơ đậu phộng và nước lọc đun sôi nhẹ 3 phút làm sốt chấm.\n4. Trải bánh tráng, xếp rau sống, bún, thịt ba chỉ, tôm và lá hẹ rồi cuốn chắc tay.',
      difficulty: 'Dễ',
      cookingTime: 30,
      servings: 4,
      imageUrl: '/assets/images/monkhaivi.jpg',
      categoryId: pickRecipeCat('Món khai vị'),
      isFeatured: true,
      calories: 290,
      protein: 22,
      carbs: 34,
      fat: 7,
    },
    {
      key: 'uc-ga-eat-clean',
      title: 'Ức Gà Nướng Mật Ong Nồi Chiên Không Dầu Eat Clean',
      description:
        'Công thức ít dầu mỡ giàu đạm, thịt ức gà mềm ẩm không bị khô, cực hợp cho thực đơn tập luyện và giảm cân.',
      ingredients:
        '400g ức gà phi lê\n2 thìa mật ong nguyên chất\n1 thìa nước tương ít muối, 1 thìa dầu ô liu\nTỏi băm, bột paprika, tiêu đen, bông cải xanh và khoai lang ăn kèm',
      instructions:
        '1. Khứa nhẹ mặt ức gà để nhanh thấm gia vị, ướp cùng mật ong, nước tương, dầu ô liu, tỏi và tiêu trong 20 phút.\n2. Làm nóng nồi chiên không dầu ở 180°C trong 3 phút.\n3. Nướng ức gà ở 180°C trong 12 phút, lật mặt và nướng thêm 6 phút đến khi vàng óng.\n4. Nghỉ 3 phút rồi thái lát ăn kèm bông cải xanh hấp và khoai lang nướng.',
      difficulty: 'Dễ',
      cookingTime: 30,
      servings: 2,
      imageUrl: '/assets/images/nguyenlieutuoi.jpg',
      categoryId: pickRecipeCat('Eat Clean'),
      isFeatured: true,
      calories: 340,
      protein: 42,
      carbs: 18,
      fat: 10,
    },
    {
      key: 'dau-hu-nam',
      title: 'Đậu Hũ Sốt Nấm Đông Cô Chay Thanh Đạm',
      description:
        'Đậu hũ non chiên vàng giòn bên ngoài, mềm béo bên trong ôm trọn lớp sốt nấm đông cô đậm đà thanh ngọt.',
      ingredients:
        '2 bìa đậu hũ non hoặc đậu hũ trắng\n100g nấm đông cô tươi, 50g cà rốt thái hoa\n2 thìa nước tương, 1 thìa dầu hào chay, 1 thìa bột năng\nHành boa rô phi thơm, tiêu xay, rau mùi',
      instructions:
        '1. Cắt đậu hũ thành miếng vuông vừa ăn, áp chảo vàng đều hai mặt với ít dầu trên chảo chống dính rồi gắp ra đĩa.\n2. Phi thơm hành boa rô, xào nhanh nấm đông cô và cà rốt 4 phút.\n3. Pha nước tương, dầu hào chay, 100ml nước lọc và 1 thìa bột năng đổ vào chảo đun sôi nhẹ.\n4. Cho đậu hũ vào rim lửa nhỏ 5 phút cho sốt áo đều rồi rắc tiêu và rau mùi.',
      difficulty: 'Dễ',
      cookingTime: 20,
      servings: 3,
      imageUrl: '/assets/images/monchay.jpg',
      categoryId: pickRecipeCat('Món Chay'),
      isFeatured: false,
      calories: 280,
      protein: 18,
      carbs: 26,
      fat: 11,
    },
    {
      key: 'canh-chua',
      title: 'Canh Chua Cá Lóc Nam Bộ Thanh Mát',
      description:
        'Nồi canh chua chuẩn vị miền Tây với vị chua dịu của me chín, thơm lừng ngò gai rau om và thịt cá lóc chắc ngọt.',
      ingredients:
        '600g cá lóc làm sạch cắt khúc\n50g me chín vắt lấy nước cốt\n1/4 quả thơm (dứa), 2 quả cà chua, 100g đậu bắp, 100g dọc mùng, 50g giá đỗ\nRau om, ngò gai, tỏi phi, nước mắm ngon, đường, ớt tươi',
      instructions:
        '1. Ướp cá lóc với 1 thìa nước mắm và chút tiêu trong 10 phút cho thịt săn chắc.\n2. Đun sôi 1.2 lít nước với nước cốt me và thơm trong 5 phút, cho cá vào nấu chín 8 phút rồi vớt bọt.\n3. Thêm cà chua, đậu bắp, dọc mùng nấu thêm 3 phút, nêm nếm cân bằng vị chua ngọt mặn.\n4. Tắt bếp, thả giá đỗ, rau om, ngò gai và rắc tỏi phi vàng lên mặt.',
      difficulty: 'Dễ',
      cookingTime: 30,
      servings: 4,
      imageUrl: '/assets/images/vietnam.jpg',
      categoryId: pickRecipeCat('Súp & Canh'),
      isFeatured: false,
      calories: 310,
      protein: 30,
      carbs: 18,
      fat: 12,
    },
    {
      key: 'bo-kho',
      title: 'Bò Kho Bánh Mì Hầm Nồi Áp Suất Mềm Nhừ',
      description:
        'Thịt nạm bò gân hầm mềm tan trong miệng cùng cà rốt, sả quế hoa hồi, ăn kèm bánh mì giòn hoặc hủ tiếu cực hấp dẫn.',
      ingredients:
        '700g thịt nạm bò hoặc bắp bò cắt quân cờ\n2 củ cà rốt cắt khúc, 3 cây sả đập dập\n1 gói gia vị bò kho, 2 hoa hồi, 1 thanh quế, 2 thìa dầu màu điều\n400ml nước dừa tươi, hành tỏi băm, rau quế, bánh mì ăn kèm',
      instructions:
        '1. Ướp thịt bò với gia vị bò kho, hành tỏi băm, 1 thìa dầu màu điều và chút nước mắm trong 30 phút.\n2. Bật chế độ xào trên nồi áp suất, phi thơm sả, hoa hồi, quế rồi đảo săn thịt bò 5 phút.\n3. Đổ nước dừa tươi ngập mặt thịt, đóng nắp hầm áp suất 25 phút cho thịt mềm rục.\n4. Xả van an toàn, cho cà rốt vào nấu thêm 8 phút, nêm vừa miệng và dọn nóng cùng bánh mì.',
      difficulty: 'Trung bình',
      cookingTime: 50,
      servings: 4,
      imageUrl: '/assets/images/lsamthuc.jpg',
      categoryId: pickRecipeCat('Nồi Áp Suất'),
      isFeatured: false,
      calories: 480,
      protein: 36,
      carbs: 38,
      fat: 20,
    },
    {
      key: 'salad-bo-ga',
      title: 'Salad Ức Gà Bơ Trứng Lòng Đào Sốt Mè Rang',
      description:
        'Đĩa salad đầy màu sắc giàu chất xơ, chất béo tốt từ trái bơ sáp, trứng lòng đào béo ngậy và sốt mè rang thơm lừng.',
      ingredients:
        '250g ức gà áp chảo xé lát\n1 quả bơ sáp chín tới, 2 quả trứng gà\n150g xà lách Romaine & rau mầm, 100g cà chua bi\n3 thìa sốt mè rang, hạt óc chó hoặc hạnh nhân rang',
      instructions:
        '1. Luộc trứng trong nước sôi đúng 6 phút rồi ngâm ngay vào bát nước đá để giữ lòng đào dẻo ngon.\n2. Áp chảo ức gà với chút dầu ô liu và tiêu đen trong 6 phút, để nguội rồi thái lát chéo.\n3. Rửa sạch xà lách, cà chua bi cắt đôi, bơ sáp thái miếng vừa ăn và xếp gọn vào tô lớn.\n4. Đặt ức gà, trứng bổ đôi lên trên, rưới sốt mè rang và rắc hạt dinh dưỡng trước khi dùng.',
      difficulty: 'Dễ',
      cookingTime: 15,
      servings: 2,
      imageUrl: '/assets/images/trangtrimonan.jpg',
      categoryId: pickRecipeCat('Món Salad'),
      isFeatured: false,
      calories: 370,
      protein: 31,
      carbs: 16,
      fat: 21,
    },
    {
      key: 'che-hat-sen',
      title: 'Chè Hạt Sen Long Nhãn Đường Phèn Thanh Nhiệt',
      description:
        'Hạt sen bùi bở lồng trong cùi nhãn giòn ngọt, quyện nước đường phèn trong vắt thơm thoang thoảng hoa bưởi giải nhiệt ngày hè.',
      ingredients:
        '200g hạt sen tươi đã bỏ tâm\n300g nhãn lồng tươi bóc vỏ tách hạt\n120g đường phèn tinh khiết\n1 lít nước lọc, 2 lá dứa tươi, 1/2 thìa nước hoa bưởi',
      instructions:
        '1. Rửa sạch hạt sen, đun sôi nhỏ lửa với nước lọc và lá dứa khoảng 20 phút cho hạt sen chín bở nhưng vẫn nguyên hạt.\n2. Cho đường phèn vào khuấy tan, đun thêm 5 phút để hạt sen ngấm vị ngọt thanh rồi vớt hạt sen ra.\n3. Khéo léo lồng từng hạt sen vào giữa cùi nhãn lồng đã tách hạt.\n4. Thả nhãn bọc sen vào nồi nước đường nấu nhanh 2 phút rồi tắt bếp, thêm nước hoa bưởi và ướp lạnh.',
      difficulty: 'Dễ',
      cookingTime: 35,
      servings: 4,
      imageUrl: '/assets/images/che.jpg',
      categoryId: pickRecipeCat('Tráng miệng'),
      isFeatured: false,
      calories: 210,
      protein: 5,
      carbs: 46,
      fat: 1,
    },
    {
      key: 'tra-dao',
      title: 'Trà Đào Cam Sả Mát Lạnh Giải Nhiệt',
      description:
        'Ly trà đen thơm dịu hòa quyện hương sả tươi, nước cam vàng chua ngọt và miếng đào ngâm giòn sần sật chuẩn quán.',
      ingredients:
        '2 túi lọc trà đen (hoặc 10g trà ô long)\n3 cây sả tươi đập dập, 1 quả cam vàng\n4 miếng đào ngâm + 30ml nước đào ngâm\n20ml siro đường, đá viên sạch, vài lá bạc hà trang trí',
      instructions:
        '1. Đun sôi 350ml nước cùng sả đập dập trong 5 phút để chiết xuất tinh dầu sả thơm nồng.\n2. Lọc bỏ bã sả, ủ trà đen trong nước sả nóng 5 phút rồi để nguội.\n3. Vắt nửa quả cam vàng lấy nước cốt, phần còn lại thái lát mỏng để trang trí.\n4. Lắc đều nước trà sả, nước cam, nước đào ngâm và siro với đá viên, rót ra ly và xếp đào miếng cùng lát cam.',
      difficulty: 'Dễ',
      cookingTime: 15,
      servings: 2,
      imageUrl: '/assets/images/douong.jpg',
      categoryId: pickRecipeCat('Đồ uống'),
      isFeatured: false,
      calories: 145,
      protein: 1,
      carbs: 35,
      fat: 0,
    },
  ];

  const recipeIdsByKey = new Map<string, number>();
  for (const r of demoRecipes) {
    const existing = await pool.query<{ id: number }>(
      `SELECT id FROM recipes WHERE LOWER(title) = LOWER($1) LIMIT 1`,
      [r.title],
    );
    if (existing.rows[0]?.id) {
      recipeIdsByKey.set(r.key, Number(existing.rows[0].id));
      continue;
    }
    const inserted = await pool.query<{ id: number }>(
      `INSERT INTO recipes (
         title, description, ingredients, instructions, difficulty, cooking_time, servings,
         image_url, category_id, author_id, status, is_featured, calories, protein, carbs, fat
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'approved', $11, $12, $13, $14, $15)
       RETURNING id`,
      [
        r.title,
        r.description,
        r.ingredients,
        r.instructions,
        r.difficulty,
        r.cookingTime,
        r.servings,
        r.imageUrl,
        r.categoryId,
        authorId,
        r.isFeatured,
        r.calories,
        r.protein,
        r.carbs,
        r.fat,
      ],
    );
    if (inserted.rows[0]?.id) {
      recipeIdsByKey.set(r.key, Number(inserted.rows[0].id));
    }
  }

  // 2. 8 Approved Demo Blog Posts across 6 categories (idempotent check by slug)
  const demoPosts = [
    {
      title: 'Bí quyết tôi dầu và bảo quản chảo gang dùng bền hàng chục năm',
      slug: 'bi-quyet-toi-dau-va-bao-quan-chao-gang',
      excerpt:
        'Hướng dẫn chi tiết cách tôi dầu tạo lớp chống dính tự nhiên và vệ sinh chảo gang đúng chuẩn không lo gỉ sét.',
      content:
        '<p>Chảo gang đúc nguyên khối càng dùng lâu càng chống dính tốt nếu bạn biết cách tôi dầu đúng kỹ thuật. Sau mỗi lần nấu, hãy rửa chảo bằng nước ấm khi còn hơi ấm, lau thật khô trên bếp nhỏ lửa 1 phút rồi thoa một lớp dầu thực vật siêu mỏng.</p><p>Tránh ngâm chảo gang qua đêm trong bồn rửa và không dùng máy rửa bát để bảo vệ lớp seasoning tự nhiên bền đẹp theo năm tháng.</p>',
      imageUrl: '/assets/images/meonauan.jpg',
      categoryId: pickBlogCat('Mẹo Vặt'),
    },
    {
      title: '5 mẹo nấu ăn nhanh gọn với nồi chiên không dầu cho người bận rộn',
      slug: '5-meo-nau-an-nhanh-gon-voi-noi-chien-khong-dau',
      excerpt:
        'Tối ưu thời gian vào bếp mỗi ngày mà vẫn đảm bảo bữa cơm ngon, giòn rụm và giảm tới 80% dầu mỡ thừa.',
      content:
        '<p>Làm nóng nồi trước 3 phút, không xếp nguyên liệu chồng kín giỏ chiên và xịt một lớp dầu ăn dạng sương mỏng là 3 nguyên tắc vàng giúp món ăn vàng đều hai mặt.</p><p>Bạn cũng có thể tận dụng giấy nến đục lỗ để giữ giỏ chiên luôn sạch sẽ, rút ngắn tối đa thời gian dọn dẹp sau bữa tối.</p>',
      imageUrl: '/assets/images/trangtrimonan.jpg',
      categoryId: pickBlogCat('Kỹ Thuật Nấu'),
    },
    {
      title: 'Cách tính lượng Calories và cân bằng Macro cho bữa cơm gia đình Việt',
      slug: 'cach-tinh-calories-can-bang-macro-bua-com-viet',
      excerpt:
        'Áp dụng nguyên tắc đĩa ăn 50-25-25 để vừa ăn ngon chuẩn vị Việt vừa duy trì cân nặng và năng lượng bền vững.',
      content:
        '<p>Một bữa ăn cân đối không cần quá khắt khe hay bỏ hoàn toàn tinh bột. Hãy ưu tiên 50% rau xanh đa dạng màu sắc, 25% đạm chất lượng cao (cá, thịt nạc, đậu phụ, trứng) và 25% tinh bột hấp thu chậm như gạo lứt hoặc khoai lang.</p><p>Kết hợp cân tiểu ly nhà bếp giúp bạn ước lượng khẩu phần chính xác chỉ sau một tuần thực hành.</p>',
      imageUrl: '/assets/images/nguyenlieutuoi.jpg',
      categoryId: pickBlogCat('Dinh Dưỡng'),
    },
    {
      title: 'Hướng dẫn phân loại và bảo quản thực phẩm tươi sống trong tủ lạnh chuẩn an toàn',
      slug: 'huong-dan-phan-loai-bao-quan-thuc-pham-tu-lanh',
      excerpt:
        'Sắp xếp ngăn mát, ngăn đông mềm và dùng hộp thủy tinh kín khí để giữ rau củ tươi gấp đôi thời gian mà không nhiễm chéo vi khuẩn.',
      content:
        '<p>Thịt cá tươi sống nên được chia khẩu phần vừa đủ một bữa vào hộp kín khí trước khi cấp đông để tránh rã đông nhiều lần làm mất dưỡng chất.</p><p>Rau ăn lá sau khi nhặt sạch nên để thật ráo nước, lót một tờ giấy thấm ẩm trong hộp bảo quản sẽ giữ độ giòn tươi lên tới 5–7 ngày.</p>',
      imageUrl: '/assets/images/baoquan.jpg',
      categoryId: pickBlogCat('An toàn'),
    },
    {
      title: 'Hành trình trăm năm của bát Phở Việt từ gánh hàng rong đến bản đồ ẩm thực thế giới',
      slug: 'hanh-trinh-tram-nam-cua-bat-pho-viet',
      excerpt:
        'Khám phá nguồn gốc, sự biến tấu giữa Phở Bắc thanh tao và Phở Nam đậm đà tạo nên biểu tượng ẩm thực Việt Nam.',
      content:
        '<p>Khởi nguồn từ đầu thế kỷ 20 tại vùng đồng bằng Bắc Bộ, bát phở giản dị với nước dùng xương hầm trong vắt, quế hồi thảo quả đã chinh phục thực khách khắp năm châu.</p><p>Dù là Phở Bắc tôn vinh vị ngọt nguyên bản của xương hay Phở Nam phóng khoáng ăn kèm rau thơm và tương đen, mỗi tô phở đều chứa đựng sự kỳ công của người đứng bếp.</p>',
      imageUrl: '/assets/images/lsamthuc.jpg',
      categoryId: pickBlogCat('Văn Hóa Ẩm Thực'),
    },
    {
      title: 'Thực đơn Eat Clean 7 ngày cho dân văn phòng không cần nấu cầu kỳ',
      slug: 'thuc-don-eat-clean-7-ngay-cho-dan-van-phong',
      excerpt:
        'Bí quyết meal-prep Chủ Nhật chỉ trong 90 phút để cả tuần có hộp cơm lành mạnh, đủ đạm, đẹp mắt và tiết kiệm chi phí.',
      content:
        '<p>Thay vì sáng nào cũng vội vã nấu nướng, hãy sơ chế sẵn 2 nguồn đạm chính (ức gà áp chảo, cá hồi hoặc đậu hũ), hấp sẵn khoai lang/gạo lứt và rửa sẵn rau củ vào chiều Chủ Nhật.</p><p>Chia vào bộ hộp thủy tinh chịu nhiệt để dễ dàng hâm nóng tại công ty mà không lo thôi nhiễm nhựa ở nhiệt độ cao.</p>',
      imageUrl: '/assets/images/monchay.jpg',
      categoryId: pickBlogCat('Healthy'),
    },
    {
      title: 'Nghệ thuật chọn dao bếp chuẩn đầu bếp cho từng loại nguyên liệu',
      slug: 'nghe-thuat-chon-dao-bep-chuan-dau-bep',
      excerpt:
        'Phân biệt dao Chef, dao Santoku, dao thái lát và cách mài dao góc 15° giúp thao tác sơ chế nhẹ nhàng, an toàn hơn.',
      content:
        '<p>Một con dao cùn thực tế dễ gây trượt tay nguy hiểm hơn dao sắc. Với căn bếp gia đình, bạn chỉ cần bộ 3–5 con dao cốt lõi gồm dao đầu bếp 20cm, dao Santoku thái rau thịt, dao gọt củ quả và kéo sơ chế gia cầm.</p><p>Kết hợp cùng thớt gỗ Teak có độ đàn hồi tự nhiên sẽ giúp giữ lưỡi dao bền bén gấp nhiều lần thớt kính hay thớt đá.</p>',
      imageUrl: '/assets/images/chef1.jpg',
      categoryId: pickBlogCat('Kỹ Thuật Nấu'),
    },
    {
      title: 'Cách chọn rau củ quả tươi theo mùa và khử tồn dư đúng cách tại nhà',
      slug: 'cach-chon-rau-cu-qua-tuoi-theo-mua-tai-nha',
      excerpt:
        'Mẹo nhận biết rau củ tươi ngon tự nhiên và quy trình rửa dưới vòi nước chảy kết hợp ngâm đúng thời gian an toàn.',
      content:
        '<p>Chọn rau củ đúng mùa vụ không chỉ có hương vị ngọt đậm nhất mà còn hạn chế tối đa thuốc bảo vệ thực vật. Hãy ưu tiên rau có cuống xanh tươi, lá không dập úng và mùi thơm đặc trưng.</p><p>Khi sơ chế, rửa trực tiếp từng lá dưới vòi nước chảy nhẹ rồi ngâm nước sạch hoặc nước muối loãng 10 phút là phương pháp khoa học giúp làm sạch hiệu quả mà không làm nát rau.</p>',
      imageUrl: '/assets/images/vietnam.jpg',
      categoryId: pickBlogCat('An toàn'),
    },
  ];

  for (const post of demoPosts) {
    const exists = await pool.query(`SELECT 1 FROM blog_posts WHERE slug = $1 LIMIT 1`, [post.slug]);
    if ((exists.rowCount ?? 0) > 0) continue;
    await pool.query(
      `INSERT INTO blog_posts (title, slug, excerpt, content, image_url, category_id, author_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'approved')`,
      [post.title, post.slug, post.excerpt, post.content, post.imageUrl, post.categoryId, authorId],
    );
  }

  // 3. KitchenCook Flagship store profile (idempotent)
  await pool.query(
    `INSERT INTO seller_profiles (user_id, store_name, store_description, phone, address, is_verified)
     VALUES ($1, 'KitchenCook Flagship Store', 'Cửa hàng chính thức KitchenCook chuyên đồ gia dụng và thiết bị nhà bếp cao cấp.', '0901234567', 'Tòa nhà Landmark 81, TP.HCM', TRUE)
     ON CONFLICT (user_id) DO NOTHING`,
    [authorId],
  );

  // 4. Equipment product categories (idempotent)
  const equipCats = [
    { name: 'Nồi & Chảo', slug: 'noi-chao', desc: 'Chảo chống dính, chảo gang, nồi inox 304 đáy từ cao cấp' },
    { name: 'Thiết bị điện bếp', slug: 'thiet-bi-dien', desc: 'Nồi chiên không dầu, nồi áp suất điện, máy xay đa năng' },
    { name: 'Dao & Dụng cụ cắt gọt', slug: 'dao-thot', desc: 'Bộ dao đầu bếp Nhật, thớt gỗ tếch kháng khuẩn, kéo bếp' },
    { name: 'Phụ kiện nhà bếp', slug: 'phu-kien-bep', desc: 'Hộp bảo quản thủy tinh, cân điện tử, dụng cụ silicone' },
  ];
  const catMap = new Map<string, number>();
  for (const c of equipCats) {
    await pool.query(
      `INSERT INTO product_categories (name, slug, type, description)
       VALUES ($1, $2, 'equipment', $3)
       ON CONFLICT (slug) DO NOTHING`,
      [c.name, c.slug, c.desc],
    );
    const res = await pool.query<{ id: number }>(
      `SELECT id FROM product_categories WHERE slug = $1 LIMIT 1`,
      [c.slug],
    );
    if (res.rows[0]?.id) {
      catMap.set(c.slug, Number(res.rows[0].id));
    }
  }

  // 5. 12 KitchenCook flagship products evenly distributed across 4 categories (idempotent per slug)
  const defaultProducts = [
    // --- Nồi & Chảo (3) ---
    {
      name: 'Chảo Gang Nguyên Khối Lodge Cast Iron Skillet 26cm',
      slug: 'chao-gang-lodge-cast-iron-skillet-26cm',
      catSlug: 'noi-chao',
      price: 1250000,
      sale_price: 990000,
      img: '/assets/images/monchinh.jpg',
      desc: 'Được đúc nguyên khối từ hợp kim gang cao cấp, đã tôi dầu sẵn bằng dầu thực vật tự nhiên. Giữ nhiệt cực lâu, tỏa nhiệt đều hoàn hảo cho món bít tết cháy cạnh áp chảo và các món đút lò.',
      specs: { 'Đường kính': '26 cm', 'Chất liệu': 'Gang đúc nguyên khối', 'Tương thích': 'Bếp từ, bếp gas, lò nướng' },
      stock: 45,
      rating: 4.9,
      reviews: 64,
      sold: 210,
      featured: true,
    },
    {
      name: 'Nồi Inox 304 Đáy Từ 5 Lớp KitchenCook Pro 24cm',
      slug: 'noi-inox-304-kitchencook-pro-24cm',
      catSlug: 'noi-chao',
      price: 1490000,
      sale_price: 1190000,
      img: '/assets/images/phobo.jpg',
      desc: 'Inox 304 chuẩn an toàn thực phẩm với kết cấu đáy 5 lớp bắt từ siêu nhanh, truyền nhiệt đều không cháy đáy. Dung tích 5.5L lý tưởng để ninh nước dùng phở, nấu canh chua và lẩu gia đình.',
      specs: { 'Đường kính': '24 cm (5.5 Lít)', 'Chất liệu': 'Inox 304 nguyên chất', 'Nắp nồi': 'Kính cường lực chống trào' },
      stock: 60,
      rating: 4.8,
      reviews: 42,
      sold: 175,
      featured: true,
    },
    {
      name: 'Chảo Chống Dính Đá Hoa Cương Sâu Lòng KitchenCook 28cm',
      slug: 'chao-chong-dinh-da-hoa-cuong-sau-long-28cm',
      catSlug: 'noi-chao',
      price: 890000,
      sale_price: 690000,
      img: '/assets/images/meonauan.jpg',
      desc: 'Lớp phủ chống dính vân đá 5 lớp không chứa PFOA siêu bền, chiên xào ít dầu mỡ và vệ sinh dễ dàng chỉ trong vài giây. Thiết kế thành cao hạn chế bắn dầu khi kho sườn hoặc xào rau.',
      specs: { 'Đường kính': '28 cm (Sâu 8.5cm)', 'Lớp phủ': 'Đá hoa cương không PFOA', 'Tay cầm': 'Gỗ sồi cách nhiệt' },
      stock: 75,
      rating: 4.8,
      reviews: 53,
      sold: 240,
      featured: true,
    },

    // --- Thiết bị điện bếp (3) ---
    {
      name: 'Nồi Chiên Không Dầu Điện Tử Philips XXL HD9650/90 (7.3L)',
      slug: 'noi-chien-khong-dau-philips-xxl-hd9650-90',
      catSlug: 'thiet-bi-dien',
      price: 4990000,
      sale_price: 3890000,
      img: '/assets/images/nguyenlieutuoi.jpg',
      desc: 'Công nghệ Twin TurboStar loại bỏ đến 90% lượng chất béo trong thực phẩm. Dung tích XXL cực đại chứa vừa cả con gà nguyên con hoặc 1.4kg nguyên liệu, tối ưu cho thực đơn Eat Clean.',
      specs: { 'Dung tích': '7.3 Lít', 'Công suất': '2225W', 'Bảo hành': '24 tháng chính hãng' },
      stock: 30,
      rating: 4.9,
      reviews: 88,
      sold: 195,
      featured: true,
    },
    {
      name: 'Nồi Áp Suất Điện Đa Năng Thông Minh Instant Pot Duo 7-in-1 (5.7L)',
      slug: 'noi-ap-suat-instant-pot-duo-7-in-1-5-7l',
      catSlug: 'thiet-bi-dien',
      price: 2850000,
      sale_price: 2350000,
      img: '/assets/images/lsamthuc.jpg',
      desc: 'Thay thế 7 thiết bị nhà bếp thông thường: nấu áp suất, nấu cơm, hấp, xào sa-tế, làm sữa chua, hâm nóng và nấu chậm. Hầm bò kho, ninh xương phở mềm nhừ nhanh hơn tới 70%.',
      specs: { 'Dung tích': '5.7 Lít (6 Quarts)', 'Lòng nồi': 'Inox 304 3 lớp', 'Công suất': '1000W' },
      stock: 40,
      rating: 4.9,
      reviews: 71,
      sold: 160,
      featured: true,
    },
    {
      name: 'Máy Xay Sinh Tố & Nấu Sữa Hạt Đa Năng KitchenCook S900',
      slug: 'may-xay-nau-sua-hat-kitchencook-s900',
      catSlug: 'thiet-bi-dien',
      price: 2190000,
      sale_price: 1790000,
      img: '/assets/images/douong.jpg',
      desc: 'Lưỡi dao 8 cánh thép Nhật tốc độ 32.000 vòng/phút kết hợp cối thủy tinh chịu nhiệt 1.75L, dễ dàng làm sữa hạt sánh mịn, sinh tố trái cây, cháo dinh dưỡng và súp nóng tự động.',
      specs: { 'Dung tích cối': '1.75 Lít (Thủy tinh Borosilicate)', 'Công suất xay/nấu': '1000W / 800W', 'Chương trình': '10 chế độ cài sẵn' },
      stock: 35,
      rating: 4.8,
      reviews: 39,
      sold: 112,
      featured: true,
    },

    // --- Dao & Dụng cụ cắt gọt (3) ---
    {
      name: 'Bộ Dao Nhà Bếp Nhật Bản Damascus VG-10 Vân Sóng (5 Món)',
      slug: 'bo-dao-bep-nhat-damascus-vg10-5-mon',
      catSlug: 'dao-thot',
      price: 2450000,
      sale_price: 1950000,
      img: '/assets/images/chef1.jpg',
      desc: 'Rèn thủ công 67 lớp thép Damascus với lõi thép siêu cứng VG-10 đạt độ cứng 60±2 HRC. Cán gỗ Pakka công thái học chống trơn trượt tuyệt đối, thái thịt bò tái mỏng đều như nhà hàng.',
      specs: { 'Lõi thép': 'VG-10 Cao Cấp (67 lớp Damascus)', 'Bộ sản phẩm': '5 dao chuyên dụng + Đế cắm gỗ óc chó' },
      stock: 32,
      rating: 5.0,
      reviews: 57,
      sold: 148,
      featured: true,
    },
    {
      name: 'Thớt Gỗ Teak Nguyên Khối Kháng Khuẩn KitchenCook 40x28cm',
      slug: 'thot-go-teak-nguyen-khoi-kitchencook-40x28',
      catSlug: 'dao-thot',
      price: 650000,
      sale_price: 490000,
      img: '/assets/images/trangtrimonan.jpg',
      desc: 'Gỗ Teak (Giá Tỵ) giàu tinh dầu tự nhiên chống ẩm mốc, không cong vênh, bề mặt mịn êm giúp bảo vệ lưỡi dao sắc bén và có rãnh hứng nước tiện lợi khi thái bít tết hoặc trái cây.',
      specs: { 'Kích thước': '40 x 28 x 3.2 cm', 'Chất liệu': 'Gỗ Teak ghép đầu thớ', 'Tính năng': 'Rãnh hứng nước & tay nắm âm' },
      stock: 80,
      rating: 4.9,
      reviews: 46,
      sold: 230,
      featured: false,
    },
    {
      name: 'Kéo Cắt Gà & Sơ Chế Thực Phẩm Thép Không Gỉ Nhật Bản',
      slug: 'keo-cat-ga-thep-khong-gi-nhat-ban',
      catSlug: 'dao-thot',
      price: 390000,
      sale_price: 295000,
      img: '/assets/images/chef2.jpg',
      desc: 'Lưỡi kéo răng cưa chống trượt làm từ thép không gỉ SK5 dày 3.5mm, dễ dàng cắt xương gà, sơ chế tôm cá, cắt rau thơm và có thể tháo rời hai lưỡi để vệ sinh sạch sẽ.',
      specs: { 'Chất liệu lưỡi': 'Thép không gỉ SK5', 'Chiều dài': '21.5 cm', 'Thiết kế': 'Tháo rời vệ sinh + Khóa an toàn' },
      stock: 90,
      rating: 4.8,
      reviews: 33,
      sold: 185,
      featured: false,
    },

    // --- Phụ kiện nhà bếp (3) ---
    {
      name: 'Bộ 6 Hộp Thủy Tinh Borosilicate Bảo Quản Thực Phẩm Chịu Nhiệt',
      slug: 'bo-6-hop-thuy-tinh-borosilicate-bao-quan',
      catSlug: 'phu-kien-bep',
      price: 750000,
      sale_price: 590000,
      img: '/assets/images/baoquan.jpg',
      desc: 'Thủy tinh Borosilicate chịu sốc nhiệt từ -20°C đến 400°C, dùng an toàn trong tủ đông, lò vi sóng và lò nướng. Gioăng silicone 4 khóa chống tràn tuyệt đối, lý tưởng cho meal-prep Eat Clean.',
      specs: { 'Số lượng': '6 hộp (370ml · 640ml · 1040ml)', 'Chất liệu': 'Thủy tinh Borosilicate + Nắp BPA-free', 'Chịu nhiệt': '-20°C đến 400°C' },
      stock: 65,
      rating: 4.9,
      reviews: 61,
      sold: 265,
      featured: true,
    },
    {
      name: 'Cân Tiểu Ly Điện Tử Nhà Bếp Độ Chính Xác 0.1g (Tối Đa 5kg)',
      slug: 'can-tieu-ly-dien-tu-nha-bep-5kg',
      catSlug: 'phu-kien-bep',
      price: 320000,
      sale_price: 245000,
      img: '/assets/images/montrangmieng.jpg',
      desc: 'Cảm biến chính xác từng 0.1g giúp cân nguyên liệu làm bánh, định lượng đạm/tinh bột Eat Clean chuẩn xác. Mặt inox chống nước dễ lau chùi, hỗ trợ trừ bì (Tare) và chuyển đổi 5 đơn vị.',
      specs: { 'Tải trọng': '0.5g – 5000g (sai số 0.1g)', 'Màn hình': 'LCD đèn nền LED', 'Nguồn điện': 'Sạc USB-C tiện lợi' },
      stock: 85,
      rating: 4.8,
      reviews: 49,
      sold: 220,
      featured: false,
    },
    {
      name: 'Bộ Dụng Cụ Nấu Ăn Silicone Chịu Nhiệt 230°C Tay Cầm Gỗ Sồi (7 Món)',
      slug: 'bo-dung-cu-silicone-chiu-nhiet-7-mon',
      catSlug: 'phu-kien-bep',
      price: 540000,
      sale_price: 420000,
      img: '/assets/images/vechungtoi.jpg',
      desc: 'Silicone thực phẩm cao cấp mềm dẻo không làm trầy xước lớp chống dính của nồi chảo, chịu nhiệt tới 230°C. Bộ gồm xẻng đảo, muôi canh, kẹp gắp, phới lồng, cọ phết dầu và ống cắm gọn gàng.',
      specs: { 'Số lượng': '7 món + Ống cắm bàn bếp', 'Chất liệu': 'Silicone chuẩn FDA + Gỗ sồi tự nhiên', 'Chịu nhiệt': 'Tối đa 230°C' },
      stock: 70,
      rating: 4.7,
      reviews: 28,
      sold: 140,
      featured: false,
    },
  ];

  const productIdsBySlug = new Map<string, number>();
  for (const p of defaultProducts) {
    const catId = catMap.get(p.catSlug) ?? [...catMap.values()][0]!;
    await pool.query(
      `INSERT INTO products (
         seller_id, category_id, name, slug, description, price, sale_price,
         image_url, images, product_type, specs, stock, unit, is_available, is_featured,
         rating, total_reviews, total_sold, status
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, 'equipment', $10, $11, 'cái', TRUE, $12,
         $13, $14, $15, 'approved'
       ) ON CONFLICT (slug) DO NOTHING`,
      [
        authorId,
        catId,
        p.name,
        p.slug,
        p.desc,
        p.price,
        p.sale_price,
        p.img,
        JSON.stringify([p.img]),
        JSON.stringify(p.specs),
        p.stock,
        p.featured,
        p.rating,
        p.reviews,
        p.sold,
      ],
    );
    const prodRes = await pool.query<{ id: number }>(
      `SELECT id FROM products WHERE slug = $1 LIMIT 1`,
      [p.slug],
    );
    if (prodRes.rows[0]?.id) {
      productIdsBySlug.set(p.slug, Number(prodRes.rows[0].id));
    }
  }

  // 6. 3 Featured KitchenCook Combo Bundles (idempotent by slug)
  const demoBundles = [
    {
      name: 'Combo Bếp Chuẩn Đầu Bếp Tại Gia (Chảo Gang + Bộ Dao Damascus + Thớt Teak)',
      slug: 'combo-bep-chuan-dau-bep-tai-gia',
      description:
        'Tiết kiệm ngay 940.000đ khi mua trọn bộ Chảo Gang Lodge 26cm, Bộ Dao Nhật Damascus VG-10 và Thớt Gỗ Teak kháng khuẩn chính hãng KitchenCook.',
      imageUrl: '/assets/images/chef1.jpg',
      originalPrice: 4350000,
      bundlePrice: 3190000,
      recipeKey: 'bit-tet',
      productSlugs: [
        'chao-gang-lodge-cast-iron-skillet-26cm',
        'bo-dao-bep-nhat-damascus-vg10-5-mon',
        'thot-go-teak-nguyen-khoi-kitchencook-40x28',
      ],
    },
    {
      name: 'Combo Eat Clean & Meal-Prep Cả Tuần (Nồi Chiên Không Dầu + Hộp Thủy Tinh + Cân)',
      slug: 'combo-eat-clean-meal-prep-ca-tuan',
      description:
        'Bộ ba trợ thủ giảm cân khoa học gồm Nồi Chiên Không Dầu Philips XXL, Bộ 6 Hộp Thủy Tinh Borosilicate và Cân Tiểu Ly Điện Tử chính xác 0.1g.',
      imageUrl: '/assets/images/baoquan.jpg',
      originalPrice: 6060000,
      bundlePrice: 4490000,
      recipeKey: 'uc-ga-eat-clean',
      productSlugs: [
        'noi-chien-khong-dau-philips-xxl-hd9650-90',
        'bo-6-hop-thuy-tinh-borosilicate-bao-quan',
        'can-tieu-ly-dien-tu-nha-bep-5kg',
      ],
    },
    {
      name: 'Combo Nấu Phở & Món Hầm Nhanh Gọn (Nồi Áp Suất + Nồi Inox 304)',
      slug: 'combo-nau-pho-mon-ham-nhanh-gon',
      description:
        'Ninh xương phở, hầm bò kho mềm nhừ trong tích tắc với Nồi Áp Suất Điện Instant Pot 5.7L kết hợp Nồi Inox 304 Đáy Từ 5 Lớp KitchenCook Pro 24cm.',
      imageUrl: '/assets/images/phobo.jpg',
      originalPrice: 4340000,
      bundlePrice: 3290000,
      recipeKey: 'pho-bo',
      productSlugs: [
        'noi-ap-suat-instant-pot-duo-7-in-1-5-7l',
        'noi-inox-304-kitchencook-pro-24cm',
      ],
    },
  ];

  for (const b of demoBundles) {
    const recipeId = recipeIdsByKey.get(b.recipeKey) ?? null;
    await pool.query(
      `INSERT INTO product_bundles (name, slug, description, image_url, original_price, bundle_price, recipe_id, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
       ON CONFLICT (slug) DO NOTHING`,
      [b.name, b.slug, b.description, b.imageUrl, b.originalPrice, b.bundlePrice, recipeId],
    );

    const bundleRes = await pool.query<{ id: number }>(
      `SELECT id FROM product_bundles WHERE slug = $1 LIMIT 1`,
      [b.slug],
    );
    const bundleId = bundleRes.rows[0]?.id;
    if (!bundleId) continue;

    for (const slug of b.productSlugs) {
      const pid = productIdsBySlug.get(slug);
      if (!pid) continue;
      await pool.query(
        `INSERT INTO bundle_items (bundle_id, product_id, quantity)
         VALUES ($1, $2, 1)
         ON CONFLICT (bundle_id, product_id) DO NOTHING`,
        [bundleId, pid],
      );
    }
  }

  // 7. Recipe -> Shop Tagged Products links (idempotent via ON CONFLICT DO NOTHING)
  const recipeTagLinks: Array<{ recipeKey: string; productSlug: string; usageNote: string }> = [
    {
      recipeKey: 'pho-bo',
      productSlug: 'noi-inox-304-kitchencook-pro-24cm',
      usageNote: 'Ninh nước dùng xương bò trong veo, giữ nhiệt đều không cháy đáy',
    },
    {
      recipeKey: 'pho-bo',
      productSlug: 'noi-ap-suat-instant-pot-duo-7-in-1-5-7l',
      usageNote: 'Rút ngắn thời gian hầm xương bò ngọt thanh chỉ còn 45 phút',
    },
    {
      recipeKey: 'pho-bo',
      productSlug: 'bo-dao-bep-nhat-damascus-vg10-5-mon',
      usageNote: 'Thái thịt thăn bò tái mỏng đều chuẩn tiệm phở Hà Nội',
    },
    {
      recipeKey: 'bit-tet',
      productSlug: 'chao-gang-lodge-cast-iron-skillet-26cm',
      usageNote: 'Tạo lớp vỏ xém cạnh hoàn hảo và giữ thịt mọng nước',
    },
    {
      recipeKey: 'bit-tet',
      productSlug: 'thot-go-teak-nguyen-khoi-kitchencook-40x28',
      usageNote: 'Để thịt nghỉ và thái lát sạch gọn nhờ rãnh hứng nước thịt',
    },
    {
      recipeKey: 'bit-tet',
      productSlug: 'bo-dao-bep-nhat-damascus-vg10-5-mon',
      usageNote: 'Cắt lát steak sắc gọn không làm nát thớ thịt bò',
    },
    {
      recipeKey: 'uc-ga-eat-clean',
      productSlug: 'noi-chien-khong-dau-philips-xxl-hd9650-90',
      usageNote: 'Nướng ức gà vàng óng mềm ẩm giảm tới 90% dầu mỡ thừa',
    },
    {
      recipeKey: 'uc-ga-eat-clean',
      productSlug: 'can-tieu-ly-dien-tu-nha-bep-5kg',
      usageNote: 'Định lượng chính xác khẩu phần đạm và mật ong theo mục tiêu calo',
    },
    {
      recipeKey: 'uc-ga-eat-clean',
      productSlug: 'bo-6-hop-thuy-tinh-borosilicate-bao-quan',
      usageNote: 'Chia sẵn hộp meal-prep bảo quản mát và hâm nóng cực tiện',
    },
    {
      recipeKey: 'banh-mi',
      productSlug: 'noi-chien-khong-dau-philips-xxl-hd9650-90',
      usageNote: 'Nướng thịt sả ớt xém cạnh và làm giòn vỏ bánh mì trong 2 phút',
    },
    {
      recipeKey: 'banh-mi',
      productSlug: 'thot-go-teak-nguyen-khoi-kitchencook-40x28',
      usageNote: 'Sơ chế thịt, rau thơm và dưa leo sạch sẽ chống trượt',
    },
    {
      recipeKey: 'suon-kho',
      productSlug: 'chao-chong-dinh-da-hoa-cuong-sau-long-28cm',
      usageNote: 'Thắng nước màu và kho sườn sánh bóng không lo cháy dính',
    },
    {
      recipeKey: 'suon-kho',
      productSlug: 'bo-dung-cu-silicone-chiu-nhiet-7-mon',
      usageNote: 'Đảo sườn nhẹ nhàng, bảo vệ trọn vẹn lớp chống dính chảo',
    },
    {
      recipeKey: 'bo-kho',
      productSlug: 'noi-ap-suat-instant-pot-duo-7-in-1-5-7l',
      usageNote: 'Hầm thịt nạm bò gân mềm tan trong 25 phút không tốn gas',
    },
    {
      recipeKey: 'bo-kho',
      productSlug: 'keo-cat-ga-thep-khong-gi-nhat-ban',
      usageNote: 'Cắt sả, sơ chế gân thịt và rau thơm nhanh gọn',
    },
    {
      recipeKey: 'dau-hu-nam',
      productSlug: 'chao-chong-dinh-da-hoa-cuong-sau-long-28cm',
      usageNote: 'Chiên áp chảo đậu hũ non vàng giòn nguyên miếng không bị vỡ',
    },
    {
      recipeKey: 'canh-chua',
      productSlug: 'noi-inox-304-kitchencook-pro-24cm',
      usageNote: 'Inox 304 không phản ứng với vị chua của me, an toàn sức khỏe',
    },
    {
      recipeKey: 'salad-bo-ga',
      productSlug: 'bo-6-hop-thuy-tinh-borosilicate-bao-quan',
      usageNote: 'Giữ rau salad và sốt mè rang tươi giòn mang đi làm',
    },
    {
      recipeKey: 'tra-dao',
      productSlug: 'may-xay-nau-sua-hat-kitchencook-s900',
      usageNote: 'Pha chế nhanh trà trái cây, sinh tố và sữa hạt mát lạnh tại nhà',
    },
  ];

  for (const link of recipeTagLinks) {
    const recipeId = recipeIdsByKey.get(link.recipeKey);
    const productId = productIdsBySlug.get(link.productSlug);
    if (!recipeId || !productId) continue;
    await pool.query(
      `INSERT INTO recipe_tagged_products (recipe_id, product_id, usage_note)
       VALUES ($1, $2, $3)
       ON CONFLICT (recipe_id, product_id) DO NOTHING`,
      [recipeId, productId, link.usageNote],
    );
  }

  await markSeedDone(pool);
  console.log(
    `[db:seed] Idempotent demo content ready (${demoRecipes.length} recipes, ${demoPosts.length} blogs, ${defaultProducts.length} KitchenCook products, ${demoBundles.length} bundles, ${recipeTagLinks.length} recipe-product tags).`,
  );
}
