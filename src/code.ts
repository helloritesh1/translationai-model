// Import types explicitly (Good Practice)
/// <reference types="@figma/plugin-typings" />

// --- Constants ---
const TARGET_LANGUAGES = ['AR', 'ES', 'NL', 'PT', 'FR'];
const FRAME_SPACING = 50;

// --- Show the UI ---
figma.showUI(__html__, { width: 350, height: 470 }); // Increased height slightly
console.log('[Code] Manual Translator UI Shown.');

// --- Global State ---
// We only store the reference to the original frame when processing
let originalFrameNodeForProcessing: FrameNode | null = null;

// --- Function to send selection update ---
function sendSelectionUpdate() {
    const selection = figma.currentPage.selection;
    let message = "No frame selected.";
    let enableGenerate = false; // Control if generate button should be enabled

    if (selection.length === 1 && selection[0].type === 'FRAME') {
        message = `Selected: ${selection[0].name}`;
        enableGenerate = true; // Enable button only if a single frame is selected
    } else if (selection.length > 1) {
         message = `${selection.length} items selected. Select only one frame.`;
    } else {
        message = `Selected: ${selection.length > 0 ? 'Non-frame item' : 'Nothing'}. Select one frame.`;
    }
    // Send both the display message and the enable state
    figma.ui.postMessage({ type: 'selection-changed', message: message, enableGenerate: enableGenerate });
}

// --- Send initial selection state ---
sendSelectionUpdate(); // Call once when plugin starts

// --- Listen for selection changes ---
figma.on('selectionchange', () => {
    console.log("[Code] Selection changed.");
    sendSelectionUpdate();
});

// --- Main Message Handler ---
figma.ui.onmessage = async (msg: any) => {
    console.log('[Code] Received message from UI:', msg.type);

    // --- Handle Prompt Generation Request ---
    if (msg.type === 'generate-prompt') {
        const selection = figma.currentPage.selection;
        if (selection.length !== 1 || selection[0].type !== 'FRAME') {
            figma.ui.postMessage({ type: 'show-status', message: 'Error: Select exactly one Frame.', isError: true });
            return;
        }
        // Store the frame reference ONLY for this process run
        originalFrameNodeForProcessing = selection[0];

        const textNodes = originalFrameNodeForProcessing.findAllWithCriteria({ types: ['TEXT'] });
        if (textNodes.length === 0) {
            figma.ui.postMessage({ type: 'show-status', message: 'No text found in the selected frame.' });
            originalFrameNodeForProcessing = null; // Clear reference if no text
            return;
        }

        const nodeIds = textNodes.map(node => node.id);
        const englishTexts = textNodes.map(node => node.characters);

        // Construct the Prompt
        let prompt = `Translate the following numbered English texts into these languages: ${TARGET_LANGUAGES.join(', ')}.\n`;
        prompt += `Maintain the numbering for each language block.\n`;
        prompt += `Provide the output ONLY in the following format, using the exact language codes (${TARGET_LANGUAGES.join(', ')}) as prefixes:\n\n`;
        englishTexts.forEach((text, index) => { prompt += `${index + 1}.\n`; TARGET_LANGUAGES.forEach(lang => { prompt += `${lang}: [Your translation for "${text.substring(0, 30)}..." here]\n`; }); prompt += "\n"; });
        prompt += `---START ENGLISH TEXTS FOR REFERENCE---\n`; englishTexts.forEach((text, index) => { prompt += `${index + 1}. ${text}\n`; }); prompt += `---END ENGLISH TEXTS FOR REFERENCE---\n`;

        console.log(`[Code] Generated prompt for ${nodeIds.length} items.`);
        figma.ui.postMessage({ type: 'prompt-generated', prompt: prompt, nodeIds: nodeIds });
    }

    // --- Handle Apply Translations Request ---
    else if (msg.type === 'apply-translations') {
        const pastedData: string = msg.pastedData;
        const originalNodeIds: string[] = msg.nodeIds;

        // Use the stored frame reference for this specific run
        if (!originalFrameNodeForProcessing) {
             figma.ui.postMessage({ type: 'apply-error', error: 'Original frame reference lost. Please generate prompt again.' });
             return;
        }
        if (!pastedData || originalNodeIds.length === 0) {
             figma.ui.postMessage({ type: 'apply-error', error: 'Missing pasted data or original node IDs.' });
             return;
        }

        // Parse the Pasted Data
        let translationsByLang: { [lang: string]: { [nodeId: string]: string } } = {};
        TARGET_LANGUAGES.forEach(lang => translationsByLang[lang] = {});
        try {
            const lines = pastedData.split('\n'); let currentItemIndex = -1;
            for (const line of lines) {
                const trimmedLine = line.trim(); if (!trimmedLine) continue;
                const itemMatch = trimmedLine.match(/^(\d+)\.\s*$/); if (itemMatch?.[1]) { currentItemIndex = parseInt(itemMatch[1], 10) - 1; continue; }
                const langMatch = trimmedLine.match(/^([A-Z]{2}):\s*(.*)$/); if (langMatch?.[1] && langMatch[2] !== undefined) {
                    const langCode = langMatch[1]; const translatedText = langMatch[2].trim();
                    if (TARGET_LANGUAGES.includes(langCode) && currentItemIndex >= 0 && currentItemIndex < originalNodeIds.length) {
                        const nodeId = originalNodeIds[currentItemIndex]; if (!translationsByLang[langCode]) { translationsByLang[langCode] = {}; } translationsByLang[langCode][nodeId] = translatedText;
                    } else if (TARGET_LANGUAGES.includes(langCode)) { console.warn(`[Code] Found lang line "${trimmedLine}" but index invalid.`); }
                }
            } console.log(`[Code] Finished parsing.`);
        } catch (parseError) {
            console.error('[Code] Error parsing AI response:', parseError); const err = parseError instanceof Error ? parseError.message : String(parseError);
            figma.ui.postMessage({ type: 'parse-error', error: `Failed to parse data. Details: ${err}` }); return;
        }

         // Font Loading & Frame Creation
                  // Font Loading & Frame Creation
         // Use findAllWithCriteria synchronously on the page
         console.log('[Code] Finding original nodes by ID...');
         const nodesInFrame = figma.currentPage.findAllWithCriteria({
            types: ['TEXT'] // We know they should be text nodes
         }).filter((n: SceneNode) => originalNodeIds.includes(n.id)); // Add type annotation for 'n'

         if (nodesInFrame.length !== originalNodeIds.length) {
             console.error(`[Code] Refind node count mismatch. Expected ${originalNodeIds.length}, found ${nodesInFrame.length}`);
             figma.ui.postMessage({ type: 'apply-error', error: `Could not refind all original text nodes (${nodesInFrame.length}/${originalNodeIds.length}).` });
             return;
         }
         console.log(`[Code] Found ${nodesInFrame.length} original nodes.`);

         // Order the found nodes according to the originalNodeIds array
         const nodeMap = new Map<string, TextNode>();
         nodesInFrame.forEach(node => {
             if (node.type === 'TEXT') { // Ensure it's a TextNode before adding
                 nodeMap.set(node.id, node);
             }
         });

         const sortedOriginalNodes: TextNode[] = originalNodeIds
            .map(id => nodeMap.get(id)) // Get node from map based on original ID order
            .filter((n): n is TextNode => n !== undefined); // Filter out any undefined results and ensure type is TextNode

         if (sortedOriginalNodes.length !== originalNodeIds.length) {
             console.error(`[Code] Node ordering mismatch after filtering. Original IDs: ${originalNodeIds.length}, Sorted Nodes: ${sortedOriginalNodes.length}`);
             figma.ui.postMessage({ type: 'apply-error', error: 'Mismatch finding/ordering text nodes after filtering.' });
             return;
         }
         console.log('[Code] Successfully reordered original nodes.');
        const fontsToLoad = new Set<FontName>();
        for (const node of sortedOriginalNodes) { if (typeof node.fontName === 'symbol') { const segments = node.getStyledTextSegments(['fontName']); for (const segment of segments) { fontsToLoad.add(segment.fontName); } } else { fontsToLoad.add(node.fontName); } }
        try {
            figma.ui.postMessage({ type: 'show-status', message: 'Loading fonts...' });
            await Promise.all(Array.from(fontsToLoad).map(font => figma.loadFontAsync(font)));
            console.log('[Code] Fonts loaded.');
            figma.ui.postMessage({ type: 'show-status', message: 'Fonts loaded. Creating frames...' });
        } catch (e) { const err = e instanceof Error ? e.message : String(e); console.error("[Code] Error loading fonts:", e); figma.notify(`❌ Font Error: ${err}`, { error: true }); figma.ui.postMessage({ type: 'show-status', message: `Font Error: ${err}`, isError: true }); return; }

        let currentX = originalFrameNodeForProcessing.x + originalFrameNodeForProcessing.width + FRAME_SPACING;
        const startY = originalFrameNodeForProcessing.y;
        let framesCreated = 0;

        for (const langCode of TARGET_LANGUAGES) {
            const translationsForLang = translationsByLang[langCode];
            if (!translationsForLang || Object.keys(translationsForLang).length === 0) { continue; }

            // Use the currently stored frame reference
            const newFrame = originalFrameNodeForProcessing.clone();
            // *** APPLY NEW NAMING STANDARD ***
            newFrame.name = `[${langCode.toUpperCase()}] ${originalFrameNodeForProcessing.name}`;
            newFrame.x = currentX; newFrame.y = startY; currentX += newFrame.width + FRAME_SPACING;

            const newTextNodesInNewFrame = newFrame.findAllWithCriteria({ types: ['TEXT'] });
            if (newTextNodesInNewFrame.length !== sortedOriginalNodes.length) { console.error(`[Code] Node count mismatch in clone for ${langCode}`); newFrame.remove(); continue; }

            let appliedCount = 0;
            for (let i = 0; i < sortedOriginalNodes.length; i++) {
                 const originalNodeId = sortedOriginalNodes[i].id;
                 const newNode = newTextNodesInNewFrame[i] as TextNode;
                 const translatedText = translationsForLang[originalNodeId];
                 if (!newNode) continue;

                 if (translatedText !== undefined) {
                    try {
                        const nodeFontsToLoad = new Set<FontName>(); if (typeof newNode.fontName === 'symbol') { const segments = newNode.getStyledTextSegments(['fontName']); for (const segment of segments) { nodeFontsToLoad.add(segment.fontName); } } else { nodeFontsToLoad.add(newNode.fontName); }
                        await Promise.all(Array.from(nodeFontsToLoad).map(font => figma.loadFontAsync(font)));
                        newNode.characters = translatedText; appliedCount++;
                    } catch (e) { console.error(`[Code] Font/Set error node ${i} lang ${langCode}:`, e); try { await figma.loadFontAsync({ family: "Inter", style: "Regular" }); newNode.characters = '[Font Err]'; } catch (e2) {} }
                 } else { console.warn(`[Code] No translation parsed for node ID ${originalNodeId} in lang ${langCode}.`); }
            }
            console.log(`[Code] Applied ${appliedCount} translations for ${langCode}.`);
            figma.currentPage.appendChild(newFrame); framesCreated++;
        } // End language loop

        // Final Status Update
        if (framesCreated > 0) {
            figma.notify(`✅ ${framesCreated} translated frames created!`, { timeout: 5000 });
            figma.ui.postMessage({ type: 'apply-success', message: `Done! ${framesCreated} frames created.` }); // Use apply-success type
        } else {
            figma.notify(`ℹ️ No frames created. Check parsed data or errors.`, { timeout: 5000 });
            figma.ui.postMessage({ type: 'show-status', message: 'Finished. No frames created.', isError: true });
        }

        originalFrameNodeForProcessing = null; // Reset frame reference after processing
    }
}; // End figma.ui.onmessage