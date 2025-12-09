import React, { useState, useEffect } from 'react';
import { ArticleData, Language } from '../types';
import { generateFullArticle, generateImage, processInlineImages } from '../services/geminiService';
import { base64ToBlobUrl } from '../utils/seoUtils';
import { Sparkles, Loader2, RefreshCw, Users, BookOpen, Scale, Image, PlusSquare } from 'lucide-react';

interface AiArticleGeneratorProps {
  data: ArticleData;
  language: Language;
  onUpdateContent: (title: string, content: string, keyword: string) => void;
  onUpdateFeaturedImage: (base64: string) => void;
  onShowToast: (message: string) => void;
}

const AiArticleGenerator: React.FC<AiArticleGeneratorProps> = ({ 
  data, 
  language, 
  onUpdateContent, 
  onUpdateFeaturedImage,
  onShowToast
}) => {
  const [topic, setTopic] = useState(data.title || 'Top 10 Travel Destinations for 2026');
  const [keyword, setKeyword] = useState(data.focusKeyword || 'Travel Destinations 2026');
  const [tone, setTone] = useState('Engaging');
  const [wordCount, setWordCount] = useState('950-1050');
  const [imageCount, setImageCount] = useState<number>(3);
  const [includeHowTo, setIncludeHowTo] = useState(false);

  const [loading, setLoading] = useState(false);
  const [hasGenerated, setHasGenerated] = useState(false);

  useEffect(() => {
    if (data.focusKeyword && data.focusKeyword !== keyword) {
      setKeyword(data.focusKeyword);
    }
    if (data.title && data.title !== topic) {
        setTopic(data.title);
    }
  }, [data.focusKeyword, data.title]);

  const handleGenerate = async () => {
    if (!topic || !keyword) {
      onShowToast("Topic and Keyword are required.");
      return;
    }
    
    setLoading(true);

    try {
      onShowToast("Generating intelligent outline...");
      const { title, content } = await generateFullArticle(
        topic, 
        keyword, 
        tone, 
        language, 
        imageCount, 
        '26-40',
        wordCount, 
        includeHowTo
      );
      
      onShowToast("Writing SEO draft...");
      let finalContent = content;
      const imagePromises = [];
      
      if (imageCount > 0) {
          onShowToast("Generating high-res images...");
          imagePromises.push(
              generateImage(title, '16:9').then(img => {
                  if (img) onUpdateFeaturedImage(base64ToBlobUrl(img));
              })
          );
      }
      
      imagePromises.push(
          processInlineImages(content).then(processedContent => {
              finalContent = processedContent;
          })
      );
      
      await Promise.all(imagePromises);
      
      onUpdateContent(title, finalContent, keyword);
      setHasGenerated(true);
      onShowToast("Article generated successfully!");

    } catch (error: any) {
      console.error("Article Generation Error:", error);
      onShowToast(error.message || "An unexpected error occurred.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white p-5 rounded-xl border border-stone-300 shadow-sm space-y-4">
      <div className="space-y-3">
        <div>
          <label className="text-[10px] font-semibold text-stone-500 uppercase flex items-center gap-1.5 mb-1">
            <BookOpen className="w-3 h-3"/> Topic
          </label>
          <input 
            type="text" 
            className="w-full bg-stone-50 border border-stone-200 rounded-lg px-3 py-2 text-xs font-medium focus:border-orange-500 outline-none"
            placeholder="e.g. The Future of Renewable Energy"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
        </div>
        <div>
          <label className="text-[10px] font-semibold text-stone-500 uppercase flex items-center gap-1.5 mb-1">
            <Sparkles className="w-3 h-3 text-orange-500"/> Focus Keyword
          </label>
          <input 
            type="text" 
            className="w-full bg-stone-50 border border-stone-200 rounded-lg px-3 py-2 text-xs font-medium focus:border-orange-500 outline-none"
            placeholder="e.g. solar power innovations"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[10px] font-semibold text-stone-500 uppercase flex items-center gap-1.5 mb-1">
              <Users className="w-3 h-3"/> Tone
            </label>
            <select 
              className="w-full bg-stone-50 border border-stone-200 rounded-lg px-3 py-2 text-xs font-medium focus:border-orange-500 outline-none"
              value={tone}
              onChange={(e) => setTone(e.target.value)}
            >
              <option>Engaging</option>
              <option>Professional</option>
              <option>Casual</option>
              <option>Witty</option>
              <option>Authoritative</option>
            </select>
          </div>
          <div>
            <label className="text-[10px] font-semibold text-stone-500 uppercase flex items-center gap-1.5 mb-1">
              <Scale className="w-3 h-3"/> Word Count
            </label>
            <select 
              className="w-full bg-stone-50 border border-stone-200 rounded-lg px-3 py-2 text-xs font-medium focus:border-orange-500 outline-none"
              value={wordCount}
              onChange={(e) => setWordCount(e.target.value)}
            >
              <option value="450-550">Short (500w)</option>
              <option value="950-1050">Medium (1000w)</option>
              <option value="1400-1600">Deep (1500w)</option>
              <option value="2200-2500">Expert (2500w)</option>
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
            <div>
                 <label className="text-[10px] font-semibold text-stone-500 uppercase flex items-center gap-1.5 mb-1">
                    <Image className="w-3 h-3"/> AI Images
                </label>
                <select 
                    className="w-full bg-stone-50 border border-stone-200 rounded-lg px-3 py-2 text-xs font-medium focus:border-orange-500 outline-none"
                    value={imageCount}
                    onChange={(e) => setImageCount(Number(e.target.value))}
                >
                    <option value={0}>No Images</option>
                    <option value={1}>Featured Only</option>
                    <option value={3}>Featured + 2 Inline</option>
                    <option value={5}>Featured + 4 Inline</option>
                </select>
            </div>
             <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 cursor-pointer">
                    <input 
                        type="checkbox" 
                        checked={includeHowTo}
                        onChange={(e) => setIncludeHowTo(e.target.checked)}
                        className="h-4 w-4 rounded border-stone-300 text-orange-600 focus:ring-orange-500"
                    />
                    <span className="text-xs font-bold text-stone-700 flex items-center gap-1.5"><PlusSquare className="w-3.5 h-3.5"/> How-To Section</span>
                </label>
             </div>
        </div>
      </div>

      <button
        onClick={handleGenerate}
        disabled={loading}
        className="w-full flex items-center justify-center gap-2 py-3 bg-stone-900 text-white rounded-xl text-sm font-bold shadow-lg shadow-stone-400/30 hover:bg-orange-600 transition-all active:scale-95 disabled:bg-stone-300"
      >
        {loading ? (
          <Loader2 className="w-5 h-5 animate-spin" />
        ) : hasGenerated ? (
          <RefreshCw className="w-5 h-5" />
        ) : (
          <Sparkles className="w-5 h-5" />
        )}
        {loading ? 'Generating...' : hasGenerated ? 'Regenerate Article' : 'Generate Full Article'}
      </button>
    </div>
  );
};

export default AiArticleGenerator;
