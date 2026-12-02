import type { LocalBookRecord, LocalChapterRecord } from './types';
import {
  getBook,
  makeChapterRecordId,
  saveBookPackage,
} from '../storage/libraryDb';

const DEMO_SEED_FLAG_KEY = 'pdl_demo_books_seeded_v1';

export const DEMO_ZH_BOOK_ID = 'demo_zh_guwen_classics';
export const DEMO_EN_BOOK_ID = 'demo_en_pride_and_prejudice';

interface RawDemoChapter {
  title: string;
  paragraphs: string[];
}

interface RawDemoBook {
  id: string;
  title: string;
  author: string;
  category: string;
  dynasty: string | null;
  language: string;
  summary: string;
  license: string;
  chapters: RawDemoChapter[];
}

const DEMO_BOOKS: RawDemoBook[] = [
  {
    id: DEMO_ZH_BOOK_ID,
    title: '古文名篇精选（测试书）',
    author: '陶渊明、范仲淹、欧阳修、苏轼',
    category: '古典文学',
    dynasty: '晋 / 宋',
    language: 'zh-CN',
    summary:
      '内置公开域中文测试典籍，收录《桃花源记》《岳阳楼记》《醉翁亭记》《前赤壁赋》四篇完整名作，便于体验排版主题、滑动翻页、目录切分、书签与语音朗读。',
    license: '公有领域（Public Domain）· 内置测试样书',
    chapters: [
      {
        title: '第一篇 · 桃花源记（陶渊明）',
        paragraphs: [
          '晋太元中，武陵人捕鱼为业。缘溪行，忘路之远近。忽逢桃花林，夹岸数百步，中无杂树，芳草鲜美，落英缤纷。渔人甚异之，复前行，欲穷其林。',
          '林尽水源，便得一山，山有小口，仿佛若有光。便舍船，从口入。初极狭，才通人。复行数十步，豁然开朗。土地平旷，屋舍俨然，有良田、美池、桑竹之属。阡陌交通，鸡犬相闻。其中往来种作，男女衣着，悉如外人。黄发垂髫，并怡然自乐。',
          '见渔人，乃大惊，问所从来。具答之。便要还家，设酒杀鸡作食。村中闻有此人，咸来问讯。自云先世避秦时乱，率妻子邑人来此绝境，不复出焉，遂与外人间隔。问今是何世，乃不知有汉，无论魏晋。此人一一为具言所闻，皆叹惋。余人各复延至其家，皆出酒食。停数日，辞去。此中人语云：“不足为外人道也。”',
          '既出，得其船，便扶向路，处处志之。及郡下，诣太守，说如此。太守即遣人随其往，寻向所志，遂迷，不复得路。',
          '南阳刘子骥，高尚士也，闻之，欣然规往。未果，寻病终。后遂无问津者。',
        ],
      },
      {
        title: '第二篇 · 岳阳楼记（范仲淹）',
        paragraphs: [
          '庆历四年春，滕子京谪守巴陵郡。越明年，政通人和，百废具兴，乃重修岳阳楼，增其旧制，刻唐贤今人诗赋于其上，属予作文以记之。',
          '予观夫巴陵胜状，在洞庭一湖。衔远山，吞长江，浩浩汤汤，横无际涯，朝晖夕阴，气象万千，此则岳阳楼之大观也，前人之述备矣。然则北通巫峡，南极潇湘，迁客骚人，多会于此，览物之情，得无异乎？',
          '若夫淫雨霏霏，连月不开，阴风怒号，浊浪排空，日星隐曜，山岳潜形，商旅不行，樯倾楫摧，薄暮冥冥，虎啸猿啼。登斯楼也，则有去国怀乡，忧谗畏讥，满目萧然，感极而悲者矣。',
          '至若春和景明，波澜不惊，上下天光，一碧万顷，沙鸥翔集，锦鳞游泳，岸芷汀兰，郁郁青青。而或长烟一空，皓月千里，浮光跃金，静影沉璧，渔歌互答，此乐何极！登斯楼也，则有心旷神怡，宠辱偕忘，把酒临风，其喜洋洋者矣。',
          '嗟夫！予尝求古仁人之心，或异二者之为，何哉？不以物喜，不以己悲，居庙堂之高则忧其民，处江湖之远则忧其君。是进亦忧，退亦忧。然则何时而乐耶？其必曰“先天下之忧而忧，后天下之乐而乐”乎！噫！微斯人，吾谁与归？时六年九月十五日。',
        ],
      },
      {
        title: '第三篇 · 醉翁亭记（欧阳修）',
        paragraphs: [
          '环滁皆山也。其西南诸峰，林壑尤美，望之蔚然而深秀者，琅琊也。山行六七里，渐闻水声潺潺，而泻出于两峰之间者，酿泉也。峰回路转，有亭翼然临于泉上者，醉翁亭也。作亭者谁？山之僧智仙也。名之者谁？太守自谓也。太守与客来饮于此，饮少辄醉，而年又最高，故自号曰醉翁也。醉翁之意不在酒，在乎山水之间也。山水之乐，得之心而寓之酒也。',
          '若夫日出而林霏开，云归而岩穴暝，晦明变化者，山间之朝暮也。野芳发而幽香，佳木秀而繁阴，风霜高洁，水落而石出者，山间之四时也。朝而往，暮而归，四时之景不同，而乐亦无穷也。',
          '至于负者歌于途，行者休于树，前者呼，后者应，伛偻提携，往来而不绝者，滁人游也。临溪而渔，溪深而鱼肥，酿泉为酒，泉香而酒洌，山肴野蔌，杂然而前陈者，太守宴也。宴酣之乐，非丝非竹，射者中，弈者胜，觥筹交错，起坐而喧哗者，众宾欢也。苍颜白发，颓然乎其间者，太守醉也。',
          '已而夕阳在山，人影散乱，太守归而宾客从也。树林阴翳，鸣声上下，游人去而禽鸟乐也。然而禽鸟知山林之乐，而不知人之乐；人知从太守游而乐，而不知太守之乐其乐也。醉能同其乐，醒能述以文者，太守也。太守谓谁？庐陵欧阳修也。',
        ],
      },
      {
        title: '第四篇 · 前赤壁赋（苏轼）',
        paragraphs: [
          '壬戌之秋，七月既望，苏子与客泛舟游于赤壁之下。清风徐来，水波不兴。举酒属客，诵明月之诗，歌窈窕之章。少焉，月出于东山之上，徘徊于斗牛之间。白露横江，水光接天。纵一苇之所如，凌万顷之茫然。浩浩乎如冯虚御风，而不知其所止；飘飘乎如遗世独立，羽化而登仙。',
          '于是饮酒乐甚，扣舷而歌之。歌曰：“桂棹兮兰桨，击空明兮溯流光。渺渺兮予怀，望美人兮天一方。”客有吹洞箫者，倚歌而和之。其声呜呜然，如怨如慕，如泣如诉，余音袅袅，不绝如缕。舞幽壑之潜蛟，泣孤舟之嫠妇。',
          '苏子愀然，正襟危坐而问客曰：“何为其然也？”客曰：“‘月明星稀，乌鹊南飞’，此非曹孟德之诗乎？西望夏口，东望武昌，山川相缪，郁乎苍苍，此非孟德之困于周郎者乎？方其破荆州，下江陵，顺流而东也，舳舻千里，旌旗蔽空，酾酒临江，横槊赋诗，固一世之雄也，而今安在哉？况吾与子渔樵于江渚之上，侣鱼虾而友麋鹿，驾一叶之扁舟，举匏樽以相属。寄蜉蝣于天地，渺沧海之一粟。哀吾生之须臾，羡长江之无穷。挟飞仙以遨游，抱明月而长终。知不可乎骤得，托遗响于悲风。”',
          '苏子曰：“客亦知夫水与月乎？逝者如斯，而未尝往也；盈虚者如彼，而卒莫消长也。盖将自其变者而观之，则天地曾不能以一瞬；自其不变者而观之，则物与我皆无尽也，而又何羡乎！且夫天地之间，物各有主，苟非吾之所有，虽一毫而莫取。惟江上之清风，与山间之明月，耳得之而为声，目遇之而成色，取之无禁，用之不竭，是造物者之无尽藏也，而吾与子之所共适。”',
          '客喜而笑，洗盏更酌。肴核既尽，杯盘狼籍。相与枕藉乎舟中，不知东方之既白。',
        ],
      },
    ],
  },
  {
    id: DEMO_EN_BOOK_ID,
    title: 'Pride and Prejudice (Selected Chapters)',
    author: 'Jane Austen',
    category: '古典文学',
    dynasty: null,
    language: 'en',
    summary:
      'Public-domain English classic (Chapters 1–3) included for testing bilingual translation, tap-to-translate, typography, swipe pagination, and English TTS.',
    license: 'Public Domain · 内置英文测试样书',
    chapters: [
      {
        title: 'Chapter 1',
        paragraphs: [
          'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.',
          'However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.',
          '“My dear Mr. Bennet,” said his lady to him one day, “have you heard that Netherfield Park is let at last?”',
          'Mr. Bennet replied that he had not.',
          '“But it is,” returned she; “for Mrs. Long has just been here, and she told me all about it.”',
          'Mr. Bennet made no answer.',
          '“Do you not want to know who has taken it?” cried his wife impatiently.',
          '“You want to tell me, and I have no objection to hearing it.”',
          'This was invitation enough.',
          '“Why, my dear, you must know, Mrs. Long says that Netherfield is taken by a young man of large fortune from the north of England; that he came down on Monday in a chaise and four to see the place, and was so much delighted with it, that he agreed with Mr. Morris immediately; that he is to take possession before Michaelmas, and some of his servants are to be in the house by the end of next week.”',
          '“What is his name?”',
          '“Bingley.”',
          '“Is he married or single?”',
          '“Oh! Single, my dear, to be sure! A single man of large fortune; four or five thousand a year. What a fine thing for our girls!”',
          '“How so? How can it affect them?”',
          '“My dear Mr. Bennet,” replied his wife, “how can you be so tiresome! You must know that I am thinking of his marrying one of them.”',
          '“Is that his design in settling here?”',
          '“Design! Nonsense, how can you talk so! But it is very likely that he may fall in love with one of them, and therefore you must visit him as soon as he comes.”',
          '“I see no occasion for that. You and the girls may go, or you may send them by themselves, which perhaps will be still better, for as you are as handsome as any of them, Mr. Bingley may like you the best of the party.”',
          '“My dear, you flatter me. I certainly have had my share of beauty, but I do not pretend to be anything extraordinary now. When a woman has five grown-up daughters, she ought to give over thinking of her own beauty.”',
          '“In such cases, a woman has not often much beauty to think of.”',
          '“But, my dear, you must indeed go and see Mr. Bingley when he comes into the neighbourhood.”',
          '“It is more than I engage for, I assure you.”',
          '“But consider your daughters. Only think what an establishment it would be for one of them. Sir William and Lady Lucas are determined to go, merely on that account, for in general, you know, they visit no newcomers. Indeed you must go, for it will be impossible for us to visit him if you do not.”',
          '“You are over-scrupulous, surely. I dare say Mr. Bingley will be very glad to see you; and I will send a few lines by you to assure him of my hearty consent to his marrying whichever he chooses of the girls; though I must throw in a good word for my little Lizzy.”',
          '“I desire you will do no such thing. Lizzy is not a bit better than the others; and I am sure she is not half so handsome as Jane, nor half so good-humoured as Lydia. But you are always giving her the preference.”',
          '“They have none of them much to recommend them,” replied he; “they are all silly and ignorant like other girls; but Lizzy has something more of quickness than her sisters.”',
          'Mr. Bennet was so odd a mixture of quick parts, sarcastic humour, reserve, and caprice, that the experience of three-and-twenty years had been insufficient to make his wife understand his character. Her mind was less difficult to develop. She was a woman of mean understanding, little information, and uncertain temper. When she was discontented, she fancied herself nervous. The business of her life was to get her daughters married; its solace was visiting and news.',
        ],
      },
      {
        title: 'Chapter 2',
        paragraphs: [
          'Mr. Bennet was among the earliest of those who waited on Mr. Bingley. He had always intended to visit him, though to the last always assuring his wife that he should not go; and till the evening after the visit was paid she had no knowledge of it. It was then disclosed in the following manner.',
          'Observing his second daughter employed in trimming a hat, he suddenly addressed her with: “I hope Mr. Bingley will like it, Lizzy.”',
          '“We are not in a way to know what Mr. Bingley likes,” said her mother resentfully, “since we are not to visit.”',
          '“But you forget, mamma,” said Elizabeth, “that we shall meet him at the assemblies, and that Mrs. Long promised to introduce him.”',
          '“I do not believe Mrs. Long will do any such thing. She has two nieces of her own. She is a selfish, hypocritical woman, and I have no opinion of her.”',
          '“No more have I,” said Mr. Bennet; “and I am glad to find that you do not depend on her serving you.”',
          'Mrs. Bennet deigned not to make any reply, but, unable to contain herself, began scolding one of her daughters.',
          '“Don’t keep coughing so, Kitty, for Heaven’s sake! Have a little compassion on my nerves. You tear them to pieces.”',
          '“Kitty has no discretion in her coughs,” said her father; “she times them ill.”',
          '“I do not cough for my own amusement,” replied Kitty fretfully. “When is your next ball to be, Lizzy?”',
          '“To-morrow fortnight.”',
          '“Aye, so it is,” cried her mother, “and Mrs. Long does not come back till the day before; so it will be impossible for her to introduce him, for she will not know him herself.”',
          '“Then, my dear, you may have the advantage of your friend, and introduce Mr. Bingley to her.”',
          '“Impossible, Mr. Bennet, impossible, when I am not acquainted with him myself; how can you be so teasing?”',
          '“I honour your circumspection. A fortnight’s acquaintance is certainly very little. One cannot know what a man really is by the end of a fortnight. But if we do not venture somebody else will; and after all, Mrs. Long and her daughters must stand their chance; and, therefore, as she will think it an act of kindness, if you decline the office, I will take it on myself.”',
          'The girls stared at their father. Mrs. Bennet said only, “Nonsense, nonsense!”',
          '“What can be the meaning of that emphatic exclamation?” cried he. “Do you consider the forms of introduction, and the stress that is laid on them, as nonsense? I cannot quite agree with you there. What say you, Mary? For you are a young lady of deep reflection, I know, and read great books and make extracts.”',
          'Mary wished to say something sensible, but knew not how.',
          '“While Mary is adjusting her ideas,” he continued, “let us return to Mr. Bingley.”',
          '“I am sick of Mr. Bingley,” cried his wife.',
          '“I am sorry to hear that; but why did not you tell me that before? If I had known as much this morning I certainly would not have called on him. It is very unlucky; but as I have actually paid the visit, we cannot escape the acquaintance now.”',
          'The astonishment of the ladies was just what he wished; that of Mrs. Bennet perhaps surpassing the rest; though, when the first tumult of joy was over, she began to declare that it was what she had expected all the while.',
        ],
      },
      {
        title: 'Chapter 3',
        paragraphs: [
          'Not all that Mrs. Bennet, however, with the assistance of her five daughters, could ask on the subject, was sufficient to draw from her husband any satisfactory description of Mr. Bingley. They attacked him in various ways—with barefaced questions, ingenious suppositions, and distant surmises; but he eluded the skill of them all, and they were at last obliged to accept the second-hand intelligence of their neighbour, Lady Lucas.',
          'Her report was highly favourable. Sir William had been delighted with him. He was quite young, wonderfully handsome, extremely agreeable, and, to crown the whole, he meant to be at the next assembly with a large party. Nothing could be more delightful! To be fond of dancing was a certain step towards falling in love; and very lively hopes of Mr. Bingley’s heart were entertained.',
          'Within a few days Mr. Bingley returned Mr. Bennet’s visit, and sat about ten minutes with him in his library. He had entertained hopes of being admitted to a sight of the young ladies, of whose beauty he had heard much; but he saw only the father. The ladies were somewhat more fortunate, for they had the advantage of ascertaining from an upper window that he wore a blue coat, and rode a black horse.',
          'An invitation to dinner was soon afterwards dispatched; and already had Mrs. Bennet planned the courses that were to do credit to her housekeeping, when an answer arrived which deferred it all. Mr. Bingley was obliged to be in town the following day, and, consequently, unable to accept the honour of their invitation. Mrs. Bennet was quite disconcerted. She could not imagine what business he could have in town so soon after his arrival in Hertfordshire; and she began to fear that he might be always flying about from one place to another, and never settled at Netherfield as he ought to be.',
          'When the evening of the assembly arrived, Mr. Bingley was good-looking and gentlemanlike; he had a pleasant countenance, and easy, unaffected manners. His sisters were fine women, with an air of decided fashion. His brother-in-law, Mr. Hurst, merely looked the gentleman; but his friend Mr. Darcy soon drew the attention of the room by his fine, tall person, handsome features, noble mien, and the report which was in general circulation within five minutes after his entrance, of his having ten thousand a year.',
          'Mr. Bingley soon made himself acquainted with all the principal people in the room; he was lively and unreserved, danced every dance, was angry that the ball closed so early, and talked of giving one himself at Netherfield. Such amiable qualities must speak for themselves. What a contrast between him and his friend! Mr. Darcy danced only once with Mrs. Hurst and once with Miss Bingley, declined being introduced to any other lady, and spent the rest of the evening in walking about the room, speaking occasionally to one of his own party.',
          'His character was decided. He was the proudest, most disagreeable man in the world, and everybody hoped that he would never come there again.',
        ],
      },
    ],
  },
];

function buildBookPackage(demo: RawDemoBook): {
  book: LocalBookRecord;
  chapters: LocalChapterRecord[];
} {
  const now = new Date().toISOString();
  const chapters: LocalChapterRecord[] = demo.chapters.map((ch, idx) => {
    const order = idx + 1;
    const plainText = ch.paragraphs.join('\n\n');
    const charCount = plainText.replace(/\s/g, '').length;
    return {
      id: makeChapterRecordId(demo.id, order),
      bookId: demo.id,
      order,
      title: ch.title,
      pageTitle: null,
      sourceUrl: null,
      loaded: true,
      charCount,
      blockCount: ch.paragraphs.length,
      blocks: ch.paragraphs.map((text) => ({
        type: 'paragraph' as const,
        text,
      })),
      plainText,
      updatedAt: now,
    };
  });

  const totalChars = chapters.reduce((sum, ch) => sum + ch.charCount, 0);

  const book: LocalBookRecord = {
    id: demo.id,
    title: demo.title,
    author: demo.author,
    authors: demo.author.split(/[、,]/).map((s) => s.trim()).filter(Boolean),
    category: demo.category,
    format: 'txt',
    sourceKind: 'local-upload',
    sourceName: '内置测试样书',
    sourceUrl: null,
    sourceBookId: demo.id,
    revisionId: null,
    revisionTimestamp: null,
    license: demo.license,
    dynasty: demo.dynasty,
    summary: demo.summary,
    language: demo.language,
    chapterCount: chapters.length,
    loadedChapterCount: chapters.length,
    totalChars,
    hasCover: false,
    hasOriginalFile: false,
    originalFileName: null,
    originalFileSize: null,
    importedAt: now,
    updatedAt: now,
  };

  return { book, chapters };
}

/**
 * Seeds one Chinese classic and one English classic into IndexedDB once
 * so users can immediately try typography, swipe paging, custom chapter split,
 * bookmarks, TTS, and bilingual translation.
 */
export async function seedDemoBooksIfNeeded(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    if (window.localStorage.getItem(DEMO_SEED_FLAG_KEY) === '1') {
      return false;
    }
  } catch {
    // Continue even if localStorage is restricted
  }

  let seededAny = false;
  for (const demo of DEMO_BOOKS) {
    const existing = await getBook(demo.id);
    if (!existing) {
      const pkg = buildBookPackage(demo);
      await saveBookPackage(pkg);
      seededAny = true;
    }
  }

  try {
    window.localStorage.setItem(DEMO_SEED_FLAG_KEY, '1');
  } catch {
    // Ignore storage error
  }
  return seededAny;
}
