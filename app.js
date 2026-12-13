// 1. Firebase Initialization
const firebaseConfig = {
    apiKey: "AIzaSyBeYN6lMzYt_yIMuJVfB_j7eYAD0DRjK9s",
    authDomain: "eschaton-wiki.firebaseapp.com",
    projectId: "eschaton-wiki",
    storageBucket: "eschaton-wiki.firebasestorage.app",
    messagingSenderId: "614710548622",
    appId: "1:614710548622:web:b2f8d13f3866cda6fe11df"
};

firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// 2. Global State Management
const state = {
    auth: {
        user: null,
        profile: null,
        isRegisterMode: false
    },
    ui: {
        currentMode: "edit", // "edit" or "view"
        searchQuery: "",
        contextTargetId: null,
        modalTargetId: null,
        inlineEditingItemId: null,
        inlineIconItemId: null
    },
    data: {
        items: [],
        activeItemId: null,
        selectedItemIds: new Set(),
        expandedNodeIds: new Set(),
        lastClickedId: null,
        itemToDeleteId: null,
        refTargetPageId: null
    },
    drag: {
        draggedItemId: null,
        dragOverTargetId: null,
        position: null, // 'inside', 'above', 'below'
        draggedTagIdx: null
    },
    timers: {
        saveTimeout: null
    },
    history: new Map()
};

// Available Slash Commands Definition
const SLASH_COMMANDS = [
    { cmd: "/h1", label: "Heading 1", snippet: "# " },
    { cmd: "/h2", label: "Heading 2", snippet: "## " },
    { cmd: "/bullet", label: "Bullet List Item", snippet: "- " },
    { cmd: "/check", label: "Checklist Item", snippet: "- [ ] " },
    { cmd: "/table", label: "Table Template", snippet: "| Column 1 | Column 2 |\n| --- | --- |\n| Item 1 | Item 2 |" }
];

// 3. API Layer (Database Operations Abstracted)
const api = {
    updatePage: async (id, data) => {
        return db.collection("pages").doc(id).update({
            ...data,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedBy: getUserDisplayName(state.auth.profile)
        });
    },
    addPage: async (data) => {
        return db.collection("pages").add({
            ...data,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedBy: getUserDisplayName(state.auth.profile)
        });
    },
    updateUser: async (uid, data) => {
        return db.collection("users").doc(uid).update(data);
    },
    deletePages: async (ids) => {
        const batch = db.batch();
        ids.forEach(id => {
            const children = state.data.items.filter(i => i.parentId === id);
            children.forEach(child => {
                batch.update(db.collection("pages").doc(child.id), { parentId: null });
            });
            batch.delete(db.collection("pages").doc(id));
        });
        return batch.commit();
    },
    updatePresence: async (data) => {
        return db.collection("presence").doc(state.auth.user.uid).set(data, { merge: true });
    },
    removePresence: async () => {
        return db.collection("presence").doc(state.auth.user.uid).delete();
    }
};

// 4. Unified Modal Management
function toggleModal(modalId, show) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    if (show) modal.classList.remove("hidden");
    else modal.classList.add("hidden");
}

function openAuthModal(isRegister = false) {
    state.auth.isRegisterMode = Boolean(isRegister);
    const registering = state.auth.isRegisterMode;

    document.getElementById("auth-modal-title").innerText = registering ? "Register" : "Sign In";
    document.getElementById("username-group").classList.toggle("hidden", !registering);
    document.getElementById("auth-submit-btn").innerText = registering ? "Register" : "Sign In";
    document.getElementById("auth-toggle-btn").innerText = registering ? "Switch to Sign In" : "Switch to Register";
    document.getElementById("auth-error").classList.add("hidden");
    toggleModal("auth-modal", true);
}

function openProfileModal() {
    hideProfileDropdown();
    if (state.auth.profile) {
        document.getElementById("profile-username").value = getUserDisplayName(state.auth.profile);
        document.getElementById("profile-color-input").value = getProfileColor(state.auth.profile);
    }
    toggleModal('profile-modal', true);
}

function openAdminModal() {
    hideProfileDropdown();
    toggleModal('admin-modal', true);
}

function openDeleteModal(ids) {
    state.data.itemToDeleteId = ids[0];
    const msgEl = document.getElementById("delete-modal-msg");
    if (ids.length > 1) {
        msgEl.innerHTML = `Are you sure you want to delete <strong>${ids.length} selected items</strong>? Sub-items will move to Root level.`;
    } else {
        const item = state.data.items.find(i => i.id === ids[0]);
        msgEl.innerHTML = `Are you sure you want to delete <strong>"${escapeHtml(item ? item.title : 'Item')}"</strong>? This action cannot be undone.`;
    }
    toggleModal('delete-modal', true);
}

function openReferenceModal() {
    document.getElementById("ref-target-input").value = "";
    document.getElementById("ref-alias-input").value = "";
    state.data.refTargetPageId = null;
    document.getElementById("ref-autocomplete-popup").classList.add("hidden");
    toggleModal('reference-modal', true);
}


// Initialize Application
window.addEventListener("DOMContentLoaded", () => {
    initAuthListener();
    initPagesRealtimeListener();
    initUsersRealtimeListener();
    initPresenceRealtimeListener();

    window.addEventListener("click", () => {
        closeContextMenu();
        hideProfileDropdown();
        hideSlashPopup();
        hideWikilinkPopup();
        const tagsAuto = document.getElementById("tag-autocomplete-popup");
        const refAuto = document.getElementById("ref-autocomplete-popup");
        if (tagsAuto) tagsAuto.classList.add("hidden");
        if (refAuto) refAuto.classList.add("hidden");
    });

    window.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            closeContextMenu();
            hideProfileDropdown();
            hideSlashPopup();
            hideWikilinkPopup();
        }
    });
});

// Extremely reliable presence disconnect (Fires on tab close, minimize, and navigation)
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
        removeUserPresence();
    } else if (state.auth.user && state.auth.profile) {
        updateUserPresence();
    }
});
window.addEventListener("beforeunload", () => removeUserPresence());

window.addEventListener("pagehide", () => removeUserPresence());

// Helper Methods
function getUserDisplayName(profile) {
    if (!profile) return "Unknown";
    if (profile.displayName && profile.displayName.trim() !== "") return profile.displayName.trim();
    if (profile.email) return profile.email.split("@")[0];
    return "User";
}

// Calculate user statistics on the fly
function getUserStats(displayName) {
    const userPages = state.data.items.filter(i => i.type === 'page' && i.updatedBy === displayName);
    const articleCount = userPages.length;
    const wordCount = userPages.reduce((acc, page) => {
        const text = (page.content || "").trim();
        return acc + (text ? text.split(/\s+/).length : 0);
    }, 0);

    return { articleCount, wordCount };
}

function getProfileColor(profile) {
    if (profile && profile.color) return profile.color;
    return "#3b82f6";
}

function escapeHtml(str) {
    return (str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

function escapeHtmlAttr(str) {
    return (str || "").replace(/'/g, "\\'").replace(/"/g, "&quot;");
}

function renderAvatarCircle(name, color, size = 20) {
    const initial = (name || "U").charAt(0).toUpperCase();
    return `<span class="user-avatar-circle" style="width:${size}px;height:${size}px;font-size:${Math.floor(size * 0.55)}px;background-color:${color || '#3b82f6'};">${initial}</span>`;
}

// 1. Realtime Listeners
function initAuthListener() {
    auth.onAuthStateChanged(user => {
        state.auth.user = user;
        if (user) {
            db.collection("users").doc(user.uid).onSnapshot(doc => {
                if (doc.exists) {
                    state.auth.profile = { uid: user.uid, ...doc.data() };
                } else {
                    state.auth.profile = { uid: user.uid, email: user.email, displayName: "", color: "#3b82f6", approved: false, isAdmin: false };
                }
                updateUserPresence();
                renderUI();
            });
        } else {
            removeUserPresence();
            state.auth.profile = null;
            renderUI();
        }
    });
}

function initPagesRealtimeListener() {
    db.collection("pages").onSnapshot(snapshot => {
        const isFirstLoad = state.data.items.length === 0;
        state.data.items = [];

        snapshot.forEach(doc => {
            const data = doc.data();
            state.data.items.push({
                id: doc.id,
                title: data.title || "Untitled",
                content: data.content || "",
                tags: Array.isArray(data.tags) ? data.tags : [],
                aliases: Array.isArray(data.aliases) ? data.aliases : [],
                type: data.type || "page",
                icon: data.icon || (data.type === 'folder' ? 'f' : (data.type === 'shortcut' ? '↗' : 'p')),
                color: data.color || null,
                parentId: data.parentId || null,
                order: typeof data.order === "number" ? data.order : 0,
                targetId: data.targetId || null,
                updatedAt: data.updatedAt,
                updatedBy: data.updatedBy || "Unknown"
            });
        });

        if (isFirstLoad) state.data.items.forEach(item => state.data.expandedNodeIds.add(item.id));

        if (state.data.items.length > 0 && !state.data.activeItemId) {
            const firstPage = state.data.items.find(i => i.type === 'page') || state.data.items[0];
            state.data.activeItemId = firstPage.id;
            state.data.selectedItemIds.clear();
            state.data.selectedItemIds.add(state.data.activeItemId);
        } else if (state.data.items.length === 0) {
            state.data.activeItemId = null;
            state.data.selectedItemIds.clear();
        }

        renderTree();
        renderActiveItem();
    });
}

// Safe upsert for user docs
api.updateUser = async (uid, data) => {
    return db.collection("users").doc(uid).set(data, { merge: true });
};

function initUsersRealtimeListener() {
    db.collection("users").onSnapshot(
        snapshot => {
            const users = [];
            snapshot.forEach(doc => users.push({ uid: doc.id, ...doc.data() }));
            renderAdminTable(users);
        },
        err => {
            console.error("Users listener error:", err);
            const tb = document.getElementById("admin-user-rows");
            if (tb) {
                tb.innerHTML = `<tr><td colspan="5" style="text-align:center; color:#c53030;">Unable to load users (${escapeHtml(err.message)}). Sign in as an Admin and check Firestore rules.</td></tr>`;
            }
        }
    );
}

async function toggleUserField(uid, field, nextValue) {
    if (!state.auth.profile?.isAdmin) {
        return showToast("Only Admins can change approval or admin roles.");
    }
    try {
        await api.updateUser(uid, { [field]: Boolean(nextValue) });
        showToast(`Updated ${field === "isAdmin" ? "admin role" : "approval status"}`);
    } catch (e) {
        console.error("Failed to update user:", e);
        showToast(`Error updating user: ${e.message}`);
    }
}



function initPresenceRealtimeListener() {
    db.collection("presence").onSnapshot(snapshot => {
        const presenceMap = new Map();
        const allActiveUsers = [];

        snapshot.forEach(doc => {
            const data = doc.data();
            if (data) {
                allActiveUsers.push(data); // Push everyone to the global list

                // Still track who is looking at what page for the tree view
                if (data.activeItemId) {
                    if (!presenceMap.has(data.activeItemId)) presenceMap.set(data.activeItemId, []);
                    presenceMap.get(data.activeItemId).push(data);
                }
            }
        });

        renderTreePresenceBadges(presenceMap);
        renderGlobalPresence(allActiveUsers);
    });
}

// Presence Helpers
function updateUserPresence() {
    if (!state.auth.user || !state.auth.profile) return;
    api.updatePresence({
        uid: state.auth.user.uid,
        name: getUserDisplayName(state.auth.profile),
        color: getProfileColor(state.auth.profile),
        email: state.auth.user.email,
        activeItemId: state.data.activeItemId,
        lastSeen: firebase.firestore.FieldValue.serverTimestamp()
    }).catch(console.error);
}

function renderGlobalPresence(presenceList) {
    const el = document.getElementById("global-presence-container");
    if (!el) return;

    // Sort so you always appear first in the list, then alphabetical
    const sortedPresence = presenceList.sort((a, b) => {
        if (state.auth.profile && a.uid === state.auth.profile.uid) return -1;
        if (state.auth.profile && b.uid === state.auth.profile.uid) return 1;
        return a.name.localeCompare(b.name);
    });

    el.innerHTML = sortedPresence.map(p => {
        const stats = getUserStats(p.name);
        // The \n characters create clean line breaks in the native browser tooltip
        const hoverText = `${p.name}\nArticles Updated: ${stats.articleCount}\nTotal Words: ${stats.wordCount.toLocaleString()}`;

        // Render slightly larger circles for the global header
        return `<span class="user-avatar-circle" 
                      style="width: 28px; height: 28px; font-size: 14px; background-color: ${p.color || '#3b82f6'}; cursor: help; transition: transform 0.1s;" 
                      title="${escapeHtmlAttr(hoverText)}"
                      onmouseover="this.style.transform='scale(1.1)'" 
                      onmouseout="this.style.transform='scale(1)'">
                    ${(p.name || "U").charAt(0).toUpperCase()}
                </span>`;
    }).join('');
}

async function removeUserPresence() {
    if (!state.auth.user) return;
    try { await api.removePresence(); } catch (err) { console.error("Remove presence error:", err); }
}

// Rendering & UI
function renderUI() {
    const elModeBtn = document.getElementById("mode-toggle-btn");
    const elPending = document.getElementById("pending-banner");

    if (state.auth.user) {
        const name = getUserDisplayName(state.auth.profile);
        const color = getProfileColor(state.auth.profile);

        document.getElementById("header-username").innerText = name;
        document.getElementById("header-avatar-slot").innerHTML = renderAvatarCircle(name, color, 20);

        document.getElementById("auth-btn").classList.add("hidden");
        document.getElementById("profile-menu-container").classList.remove("hidden");

        const isApproved = state.auth.profile && state.auth.profile.approved;
        if (isApproved) {
            elPending.classList.add("hidden");
            elModeBtn.disabled = false;
        } else {
            elPending.classList.remove("hidden");
            state.ui.currentMode = "view";
            elModeBtn.disabled = true;
            elModeBtn.innerText = "[View Only]";
        }

        if (state.auth.profile && state.auth.profile.isAdmin) {
            document.getElementById("dropdown-admin-item").classList.remove("hidden");
        }
    } else {
        document.getElementById("header-username").innerText = "Not Signed In";
        document.getElementById("header-avatar-slot").innerHTML = "";
        document.getElementById("profile-menu-container").classList.add("hidden");
        elPending.classList.add("hidden");
        document.getElementById("auth-btn").classList.remove("hidden");
        state.ui.currentMode = "view";
        elModeBtn.disabled = true;
        elModeBtn.innerText = "[View Only]";
    }

    const canEdit = state.auth.profile && state.auth.profile.approved;
    document.getElementById("new-page-btn").disabled = !canEdit;
    document.getElementById("new-folder-btn").disabled = !canEdit;

    if (canEdit && elModeBtn.disabled === false) {
        elModeBtn.innerText = state.ui.currentMode === "edit" ? "[Editing]" : "[Viewing]";
    }

    renderTree();
    renderActiveItem();
}

function toggleViewMode() {
    if (!state.auth.profile || !state.auth.profile.approved) return;
    state.ui.currentMode = state.ui.currentMode === "edit" ? "view" : "edit";
    document.getElementById("mode-toggle-btn").innerText = state.ui.currentMode === "edit" ? "[Editing]" : "[Viewing]";
    renderTree();
    renderActiveItem();
}

function toggleProfileDropdown(e) {
    e.stopPropagation();
    document.getElementById("profile-dropdown").classList.toggle("hidden");
}
function hideProfileDropdown() {
    document.getElementById("profile-dropdown").classList.add("hidden");
}

function renderTree() {
    const elTree = document.getElementById("tree-container");
    elTree.innerHTML = "";
    if (state.data.items.length === 0) {
        elTree.innerHTML = `<div style="padding: 12px; font-size: 12px; color: #888; text-align: center;">No items yet.</div>`;
        return;
    }

    let filteredItems = state.data.items;
    const qRaw = state.ui.searchQuery.trim().toLowerCase();

    if (qRaw !== "") {
        const tagMatches = qRaw.match(/#[a-z0-9_-]+/g) || [];
        const requiredTags = tagMatches.map(t => t.slice(1));
        const textQuery = qRaw.replace(/#[a-z0-9_-]+/g, '').trim();

        filteredItems = state.data.items.filter(i => {
            let matchesTags = true;
            if (requiredTags.length > 0) {
                const itemTags = (i.tags || []).map(t => t.toLowerCase());
                const contentStr = (i.content || "").toLowerCase();
                matchesTags = requiredTags.every(rt => itemTags.some(it => it.includes(rt)) || contentStr.includes(`#${rt}`));
            }

            let matchesText = true;
            if (textQuery) {
                matchesText = i.title.toLowerCase().includes(textQuery) ||
                    (i.content || "").toLowerCase().includes(textQuery) ||
                    (i.tags || []).some(t => t.toLowerCase().includes(textQuery)) ||
                    (i.aliases || []).some(a => a.toLowerCase().includes(textQuery));
            }
            return matchesTags && matchesText;
        });
    }

    const rootItems = filteredItems.filter(i => qRaw !== "" ? true : i.parentId === null).sort((a, b) => a.order - b.order);
    if (rootItems.length === 0) {
        elTree.innerHTML = `<div style="padding: 12px; font-size: 12px; color: #888; text-align: center;">No matching items.</div>`;
        return;
    }

    rootItems.forEach(item => elTree.appendChild(createTreeNodeElement(item, 0)));
}

function createTreeNodeElement(item, depth) {
    const children = state.data.items.filter(i => i.parentId === item.id).sort((a, b) => a.order - b.order);
    const hasChildren = children.length > 0;
    const isExpanded = state.data.expandedNodeIds.has(item.id) || state.ui.searchQuery.trim() !== "";
    const isActive = item.id === state.data.activeItemId;
    const isSelected = state.data.selectedItemIds.has(item.id);
    const canEdit = state.auth.profile && state.auth.profile.approved;
    const isEditingMode = canEdit && state.ui.currentMode === "edit";

    const nodeContainer = document.createElement("div");
    nodeContainer.className = "tree-node";

    const row = document.createElement("div");
    row.className = `tree-row ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}`;
    row.style.paddingLeft = `${depth * 14 + 8}px`;
    row.dataset.id = item.id;

    if (isEditingMode) {
        row.draggable = true;
        row.ondragstart = (e) => handleDragStart(e, item.id);
        row.ondragover = (e) => handleDragOver(e, item.id);
        row.ondragleave = (e) => handleDragLeave(e, item.id);
        row.ondrop = (e) => handleDrop(e, item.id);
        row.ondragend = handleDragEnd;
    }

    row.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); openContextMenu(e, item.id); };
    row.onclick = (e) => {
        e.stopPropagation();
        if (e.ctrlKey || e.metaKey) {
            if (state.data.selectedItemIds.has(item.id)) state.data.selectedItemIds.delete(item.id);
            else state.data.selectedItemIds.add(item.id);
        } else {
            state.data.selectedItemIds.clear();
            state.data.selectedItemIds.add(item.id);
        }
        state.data.lastClickedId = item.id;

        if (item.type === 'page') state.data.activeItemId = item.id;
        else if (item.type === 'shortcut' && item.targetId) state.data.activeItemId = item.targetId;

        updateUserPresence();
        renderTree();
        renderActiveItem();
    };

    row.ondblclick = (e) => {
        e.stopPropagation();
        if (hasChildren || item.type === "folder") {
            if (state.data.expandedNodeIds.has(item.id)) state.data.expandedNodeIds.delete(item.id);
            else state.data.expandedNodeIds.add(item.id);
            renderTree();
        }
    };

    const chevron = document.createElement("span");
    chevron.className = "tree-chevron";
    if (hasChildren || item.type === "folder") {
        chevron.innerText = isExpanded ? "v" : ">";
        chevron.onclick = (e) => {
            e.stopPropagation();
            if (state.data.expandedNodeIds.has(item.id)) state.data.expandedNodeIds.delete(item.id);
            else state.data.expandedNodeIds.add(item.id);
            renderTree();
        };
    } else chevron.style.visibility = "hidden";
    row.appendChild(chevron);

    // Icon logic
    if (state.ui.inlineIconItemId === item.id) {
        const input = document.createElement("input");
        input.type = "text"; input.className = "inline-icon-input"; input.value = item.icon || "p";
        let isSaved = false;
        const save = async () => { if (!isSaved) { isSaved = true; await saveInlineIcon(item.id, input.value); } };
        input.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") save(); else if (e.key === "Escape") { isSaved = true; state.ui.inlineIconItemId = null; renderTree(); } };
        input.onblur = save; input.onclick = e => e.stopPropagation();
        row.appendChild(input); setTimeout(() => { input.focus(); input.select(); }, 10);
    } else {
        const icon = document.createElement("span");
        icon.className = "tree-icon";
        if (item.type === "folder") {
            icon.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="vertical-align: text-bottom;"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;
            icon.style.color = item.color || "#888";
        } else {
            icon.innerText = item.icon.length === 1 && item.icon.match(/[a-zA-Z0-9]/) ? `[${item.icon}]` : item.icon;
            if (item.color) icon.style.color = item.color;
        }
        row.appendChild(icon);
    }

    // Title logic
    if (state.ui.inlineEditingItemId === item.id) {
        const input = document.createElement("input");
        input.type = "text"; input.className = "inline-rename-input"; input.value = item.title || "";
        let isSaved = false;
        const save = async () => { if (!isSaved) { isSaved = true; await saveInlineRename(item.id, input.value); } };
        input.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") save(); else if (e.key === "Escape") { isSaved = true; state.ui.inlineEditingItemId = null; renderTree(); } };
        input.onblur = save; input.onclick = e => e.stopPropagation();
        row.appendChild(input); setTimeout(() => { input.focus(); input.select(); }, 10);
    } else {
        const title = document.createElement("span");
        title.className = "tree-title"; title.innerText = item.title || "Untitled";
        if (item.color && !isActive) title.style.color = item.color;
        row.appendChild(title);
    }

    nodeContainer.appendChild(row);

    if (hasChildren && state.ui.searchQuery.trim() === "") {
        const childrenContainer = document.createElement("div");
        childrenContainer.className = `tree-children ${isExpanded ? '' : 'collapsed'}`;
        children.forEach(child => childrenContainer.appendChild(createTreeNodeElement(child, depth + 1)));
        nodeContainer.appendChild(childrenContainer);
    }

    return nodeContainer;
}

// Tree Presence
function renderTreePresenceBadges(presenceMap) {
    document.querySelectorAll(".tree-presence-group").forEach(el => el.remove());
    presenceMap.forEach((users, itemId) => {
        const row = document.querySelector(`.tree-row[data-id="${itemId}"]`);
        if (row) {
            const container = document.createElement("span");
            container.className = "tree-presence-group";
            container.innerHTML = users.map(u => renderAvatarCircle(u.name, u.color, 16)).join('');
            row.appendChild(container);
        }
    });
}
function renderHeaderPresenceBadges(presenceList) {
    const el = document.getElementById("presence-container");
    el.innerHTML = presenceList.map(p => renderAvatarCircle(p.name, p.color, 20)).join('');
}


// Context Menu
function openContextMenu(e, id) {
    if (!state.auth.profile || !state.auth.profile.approved) return;
    if (!state.data.selectedItemIds.has(id)) {
        state.data.selectedItemIds.clear();
        state.data.selectedItemIds.add(id);
        state.data.activeItemId = id;
        renderTree(); renderActiveItem();
    }
    state.ui.contextTargetId = id;
    state.ui.modalTargetId = id;

    const menu = document.getElementById("context-menu");
    menu.style.display = "block";
    menu.classList.remove("hidden");

    // Positioning
    let left = e.clientX; let top = e.clientY;
    if (left + menu.offsetWidth > window.innerWidth) left = Math.max(10, window.innerWidth - menu.offsetWidth - 10);
    if (top + menu.offsetHeight > window.innerHeight) top = Math.max(10, top - menu.offsetHeight);
    menu.style.left = `${left}px`; menu.style.top = `${top}px`;
}
function closeContextMenu() { document.getElementById("context-menu").classList.add("hidden"); }

async function handleContextAction(action) {
    const targetId = state.ui.contextTargetId;
    closeContextMenu();
    if (!targetId || !state.auth.profile.approved) return;
    const targetIds = state.data.selectedItemIds.has(targetId) ? Array.from(state.data.selectedItemIds) : [targetId];

    if (action === "icon") { state.ui.inlineIconItemId = targetId; renderTree(); }
    else if (action === "color") {
        const item = state.data.items.find(i => i.id === targetId);
        document.getElementById("color-input").value = item?.color || "#3b82f6";
        toggleModal('color-modal', true);
    }
    else if (action === "rename") { state.ui.inlineEditingItemId = targetId; renderTree(); }
    else if (action === "delete") openDeleteModal(targetIds);
    else if (action === "subpage") createNewItem('page', targetId);
    else if (action === "subfolder") createNewItem('folder', targetId);
    else if (action === "reference") openReferenceModal();
}

// Action Specific Operations
async function createNewItem(type = 'page', targetParentId = null) {
    if (!state.auth.profile?.approved) return showToast("Account pending approval.");
    const siblings = state.data.items.filter(i => i.parentId === targetParentId);
    const order = siblings.length > 0 ? Math.max(...siblings.map(s => s.order)) + 1 : 0;

    try {
        const docRef = await api.addPage({
            title: type === 'folder' ? "New Folder" : "Untitled Page", content: "", tags: [], aliases: [], type, icon: type === 'folder' ? 'f' : 'p', color: null, parentId: targetParentId, order
        });
        if (targetParentId) state.data.expandedNodeIds.add(targetParentId);
        state.data.activeItemId = docRef.id;
        state.data.selectedItemIds.clear(); state.data.selectedItemIds.add(docRef.id);
        updateUserPresence(); showToast(`Created new ${type}`);
    } catch (e) { showToast("Error creating item"); }
}

async function confirmDeleteItem() {
    const ids = state.data.selectedItemIds.size > 0 ? Array.from(state.data.selectedItemIds) : [state.data.itemToDeleteId];
    try {
        await api.deletePages(ids);
        state.data.selectedItemIds.clear(); state.data.activeItemId = null;
        showToast("Items deleted");
    } catch (e) { showToast("Error deleting items"); }
    finally { toggleModal('delete-modal', false); }
}

async function saveFolderColor(hex) {
    const color = hex !== undefined ? hex : document.getElementById("color-input").value;
    const ids = state.data.selectedItemIds.has(state.ui.modalTargetId) ? Array.from(state.data.selectedItemIds) : [state.ui.modalTargetId];
    try {
        const batch = db.batch();
        ids.forEach(id => batch.update(db.collection("pages").doc(id), { color }));
        await batch.commit(); showToast("Color updated"); toggleModal('color-modal', false);
    } catch (e) { showToast("Error saving color"); }
}
function setPresetColor(hex) { document.getElementById("color-input").value = hex || "#ffffff"; saveFolderColor(hex); }

async function saveInlineRename(id, title) {
    state.ui.inlineEditingItemId = null;
    if (title.trim()) {
        try { await api.updatePage(id, { title: title.trim() }); showToast("Renamed successfully"); }
        catch (e) { showToast("Error renaming"); }
    } else renderTree();
}

async function saveInlineIcon(id, icon) {
    state.ui.inlineIconItemId = null;
    const ids = state.data.selectedItemIds.has(id) ? Array.from(state.data.selectedItemIds) : [id];
    try {
        const batch = db.batch();
        ids.forEach(tid => batch.update(db.collection("pages").doc(tid), { icon: icon.trim() || 'p', updatedAt: firebase.firestore.FieldValue.serverTimestamp() }));
        await batch.commit(); showToast("Icon updated");
    } catch (e) { showToast("Error updating icon"); }
}

// Main Editor Output
function renderActiveItem() {
    const editor = document.getElementById("main-editor");
    const empty = document.getElementById("empty-workspace");

    if (state.data.items.length === 0 || !state.data.activeItemId) {
        editor.classList.add("hidden"); empty.classList.remove("hidden"); return;
    }
    editor.classList.remove("hidden"); empty.classList.add("hidden");

    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!item) return;

    renderBreadcrumbs(item);
    const titleInput = document.getElementById("item-title");
    if (document.activeElement !== titleInput) titleInput.value = item.title || "";

    document.getElementById("editor-type-badge").innerText = item.type === "folder" ? "Folder" : "Page";
    document.getElementById("editor-author").innerText = `Author: ${item.updatedBy || 'Unknown'}`;

    const canEdit = state.auth.profile?.approved;
    const isEditing = canEdit && state.ui.currentMode === "edit";
    titleInput.disabled = !isEditing;

    renderTagAndAliasChips(item, isEditing);
    updateStatsBar(item.content);

    const splitWrap = document.getElementById("edit-split-wrap");
const liveEd = document.getElementById("live-editor");
    const rdr = document.getElementById("rendered-view");

    if (item.type === "folder") {
        liveEd.classList.add("hidden");
        rdr.classList.add("hidden");
    } else if (isEditing) {
        rdr.classList.add("hidden");
        liveEd.classList.remove("hidden");
        const isAlreadyShowingItem = liveEd.dataset.boundItemId === item.id;
        const isTypingInsideEditor = document.activeElement === liveEd || liveEd.contains(document.activeElement);
        if (!isAlreadyShowingItem) {
            liveEd.dataset.boundItemId = item.id;
            renderDocsSurface(item.content || "", isTypingInsideEditor ? 0 : -1);
        } else if (!isTypingInsideEditor) {
            renderDocsSurface(item.content || "", -1);
        }
    } else {
        liveEd.classList.add("hidden");
        rdr.classList.remove("hidden");
        renderFormattedView(item.content || "");
    }

    document.getElementById("editor-status").innerText = canEdit ? (isEditing ? "Editing" : "Viewing") : "Read-Only";

    // Subitems & Backlinks simplified rendering
    renderSubitems(item);
    renderBacklinks(item);
}

function getPageHistory(pageId) {
    if (!state.history.has(pageId)) {
        state.history.set(pageId, {
            undoStack: [],
            redoStack: [],
            applying: false
        });
    }
    return state.history.get(pageId);
}

function recordClientEdit(pageId, prevContent, nextContent) {
    if (!pageId || prevContent === nextContent) return;
    const hist = getPageHistory(pageId);
    if (hist.applying) return;

    hist.undoStack.push(prevContent);
    if (hist.undoStack.length > 100) hist.undoStack.shift();
    // Redo is only available if the user hasn't done anything else since undoing
    hist.redoStack = [];
}

function applyClientHistoryStep(direction) {
    if (!state.auth.profile?.approved || !state.data.activeItemId || state.ui.currentMode === "view") return;
    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    const editorEl = document.getElementById("live-editor");
    if (!item || item.type === "folder" || !editorEl) return;

    const hist = getPageHistory(item.id);
    const currentContent = item.content || "";

    let targetContent = null;
    if (direction === "undo") {
        if (hist.undoStack.length === 0) return;
        targetContent = hist.undoStack.pop();
        hist.redoStack.push(currentContent);
    } else if (direction === "redo") {
        if (hist.redoStack.length === 0) return;
        targetContent = hist.redoStack.pop();
        hist.undoStack.push(currentContent);
    }
    if (targetContent === null) return;

    hist.applying = true;
    const lineIdx = Math.max(0, getActiveLineIndex(editorEl));
    item.content = targetContent;
    renderDocsSurface(targetContent, lineIdx);
    savePageContentNow(targetContent, { skipHistory: true });
    hist.applying = false;
}

function savePageContentNow(content, opts = {}) {
    if (!state.auth.profile?.approved || !state.data.activeItemId || state.ui.currentMode === "view") return;
    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!item) return;

    const nextContent = item.type === "folder" ? "" : content;
    const prevContent = item.content || "";
    if (!opts.skipHistory) {
        recordClientEdit(item.id, prevContent, nextContent);
    }

    item.content = nextContent;
    updateStatsBar(item.content);
    document.getElementById("editor-status").innerText = "Saving...";
    clearTimeout(state.timers.saveTimeout);

    state.timers.saveTimeout = setTimeout(async () => {
        try {
            await api.updatePage(state.data.activeItemId, {
                title: document.getElementById("item-title").value,
                content: item.content
            });
            document.getElementById("editor-status").innerText = "Saved";
        } catch (e) {
            document.getElementById("editor-status").innerText = "Save failed";
        }
    }, 400);
}

function getDocsLinesFromDom(editorEl) {
    if (!editorEl) return [""];
    return serializeEditorToMarkdown(editorEl).split("\n");
}

function handleEditorInput() {
    const liveEd = document.getElementById("live-editor");
    if (liveEd && !liveEd.classList.contains("hidden")) {
        savePageContentNow(getDocsLinesFromDom(liveEd).join("\n"));
    }
}

function parseContentBlocks(content) {
    const rawLines = (content || "").split("\n");
    const blocks = [];
    let i = 0;

    while (i < rawLines.length) {
        const line = rawLines[i];
        const openMatch = line.match(/^>([a-zA-Z0-9_-]*)\s*$/);

        if (openMatch) {
            const lang = openMatch[1] || "";
            const startLineIdx = i;
            const codeLines = [];
            let closed = false;
            let endLineIdx = i;

            i += 1;
            while (i < rawLines.length) {
                if (/^<\s*$/.test(rawLines[i])) {
                    closed = true;
                    endLineIdx = i;
                    i += 1;
                    break;
                }
                // If another block opener appears on an unclosed block, close cleanly before it
                if (codeLines.length > 0 && /^>[a-zA-Z0-9_-]*\s*$/.test(rawLines[i])) {
                    break;
                }
                codeLines.push(rawLines[i]);
                endLineIdx = i;
                i += 1;
            }

            blocks.push({
                type: "code",
                lang,
                closed,
                startLineIdx,
                endLineIdx,
                codeLines,
                rawText: rawLines.slice(startLineIdx, endLineIdx + 1).join("\n")
            });
        } else {
            blocks.push({
                type: "line",
                lineIdx: i,
                text: line
            });
            i += 1;
        }
    }

    return blocks;
}

function renderCodeBlockHtml(block, editable = false) {
    const ceAttr = editable ? 'contenteditable="true"' : "";
    const bodyHtml = escapeHtml(block.codeLines.join("\n")) || "<br>";
    return `<pre class="discord-code-block" data-code-block="true" data-start-line="${block.startLineIdx}" data-end-line="${block.endLineIdx}" data-lang="${escapeHtmlAttr(block.lang)}" data-closed="${block.closed}"><code ${ceAttr}>${bodyHtml}</code></pre>`;
}

function extractCodeElementText(codeEl) {
    if (!codeEl) return "";
    const lines = [];
    let currentLine = "";

    const pushLine = () => {
        lines.push(currentLine);
        currentLine = "";
    };

    const walk = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
            currentLine += (node.nodeValue || "").replace(/\u00a0/g, " ").replace(/\u200b/g, "");
            return;
        }
        if (node.nodeName === "BR") {
            // Trailing <br> inside a block element is just a visual placeholder in contenteditable
            if (node.parentNode && node.parentNode !== codeEl && node.nextSibling === null) {
                return;
            }
            pushLine();
            return;
        }
        if (node.nodeType === Node.ELEMENT_NODE) {
            const isBlock = /^(DIV|P|PRE)$/.test(node.tagName);
            if (isBlock && (currentLine.length > 0 || lines.length > 0)) {
                pushLine();
            }
            Array.from(node.childNodes).forEach(walk);
            if (isBlock && node.nextSibling) {
                pushLine();
            }
        }
    };

    Array.from(codeEl.childNodes).forEach(walk);
    lines.push(currentLine);
    return lines.join("\n").replace(/\r\n/g, "\n").replace(/\n$/, "");
}

function serializeEditorToMarkdown(editorEl) {
    const outputLines = [];
    const children = Array.from(editorEl.children);

    const pushLineElement = (el) => {
        const rawText = getLineTextWithoutSublists(el);
        const chk = el.querySelector('input[type="checkbox"]');
        if (chk) {
            const indent = ((el.dataset.raw || "").match(/^( *)/) || ["", ""])[1];
            outputLines.push(`${indent}- [${chk.checked ? "x" : " "}] ${rawText.trim()}`);
            return;
        }
        if (el.tagName === "LI") {
            const rawAttr = el.dataset.raw || "- ";
            const match = rawAttr.match(/^( *)([-*+])(?: +|$)/);
            const indent = match ? match[1] : "";
            const marker = match ? match[2] : "-";
            outputLines.push(`${indent}${marker} ${rawText}`);
            return;
        }
        if (el.tagName === "H1") {
            const cleanHeading = rawText.replace(/^#\s+/, "");
            outputLines.push(`# ${cleanHeading}`);
            return;
        }
        if (el.tagName === "H2") {
            const cleanHeading = rawText.replace(/^##\s+/, "");
            outputLines.push(`## ${cleanHeading}`);
            return;
        }
        outputLines.push(rawText);
    };

    for (const child of children) {
        if (child.matches && child.matches('[data-code-block="true"]')) {
            const codeEl = child.querySelector("code");
            const lang = child.dataset.lang || "";
            const wasClosed = child.dataset.closed === "true";
            const codeText = extractCodeElementText(codeEl);

            outputLines.push(">" + lang);
            if (codeText.length > 0) {
                outputLines.push(...codeText.split("\n"));
            }
            if (wasClosed) {
                outputLines.push("<");
            }
        } else if (child.tagName === "UL") {
            const items = Array.from(child.querySelectorAll("li")).filter(li => !li.querySelector("li"));
            items.forEach(pushLineElement);
        } else {
            pushLineElement(child);
        }
    }

    return outputLines.join("\n");
}

function renderFormattedView(content) {
    const rdr = document.getElementById("rendered-view");
    if (!rdr) return;
    if (!content) {
        rdr.innerHTML = '<em style="color:#888;">(Empty page)</em>';
        return;
    }

    const formatInline = (text) =>
    escapeHtml(text)
        .replace(/\n/g, "<br>")
        .replace(
            /\[\[(.*?)\]\]/g,
            (_, p) => `<span class="wiki-link" contenteditable="false" onclick="event.stopPropagation(); navigateToPage('${escapeHtmlAttr(p.trim())}')">[[${p.trim()}]]</span>`
        );

    const blocks = parseContentBlocks(content);
    const out = [];
    const listStack = [];

    const closeListsAboveIndent = (targetIndent) => {
        while (listStack.length > 0 && listStack[listStack.length - 1].indent > targetIndent) {
            const top = listStack.pop();
            out.push("</ul>");
            if (top.hasSublist) {
                out.push("</li>");
            }
        }
    };

    const closeAllLists = () => closeListsAboveIndent(-1);

    blocks.forEach((block) => {
        if (block.type === "code") {
            closeAllLists();
            out.push(renderCodeBlockHtml(block, false));
            return;
        }

        const line = block.text;
        const idx = block.lineIdx;

        if (/^\s*(-|\*|\d+\.)?\s*\[ \]/.test(line)) {
            closeAllLists();
            const body = formatInline(line.replace(/^\s*(-|\*|\d+\.)?\s*\[ \]\s*/, ""));
            out.push(`<div class="checklist-row"><input type="checkbox" onchange="toggleChecklistLine(${idx}, true)" /> <span>${body}</span></div>`);
            return;
        }
        if (/^\s*(-|\*|\d+\.)?\s*\[x\]/i.test(line)) {
            closeAllLists();
            const body = formatInline(line.replace(/^\s*(-|\*|\d+\.)?\s*\[x\]\s*/i, ""));
            out.push(`<div class="checklist-row checked"><input type="checkbox" checked onchange="toggleChecklistLine(${idx}, false)" /> <del style="color:#888;">${body}</del></div>`);
            return;
        }

        const bulletMatch = line.replace(/\t/g, "  ").match(/^( *)[-*+] +(.*)$/);
        if (bulletMatch) {
            const indent = bulletMatch[1].length;
            const itemHtml = formatInline(bulletMatch[2].trim());

            if (listStack.length === 0) {
                out.push('<ul class="wiki-bullet-list">');
                listStack.push({ indent, hasSublist: false });
                out.push(`<li>${itemHtml}</li>`);
                return;
            }

            const top = listStack[listStack.length - 1];
            if (indent > top.indent) {
                const prevLiIdx = out.lastIndexOf("</li>");
                if (prevLiIdx !== -1) out.splice(prevLiIdx, 1);
                top.hasSublist = true;
                out.push('<ul class="wiki-bullet-list wiki-sublist">');
                listStack.push({ indent, hasSublist: false });
                out.push(`<li>${itemHtml}</li>`);
            } else if (indent < top.indent) {
                closeListsAboveIndent(indent);
                out.push(`<li>${itemHtml}</li>`);
            } else {
                out.push(`<li>${itemHtml}</li>`);
            }
            return;
        }

        closeAllLists();

        const esc = formatInline(line);
        if (/^#\s+(.*)/.test(line)) {
            out.push(`<h1 style="font-size: 18px; font-weight:700; margin: 12px 0 6px 0; border-bottom: 1px solid #eee; padding-bottom: 4px;">${esc.replace(/^#\s+/, "")}</h1>`);
        } else if (/^##\s+(.*)/.test(line)) {
            out.push(`<h2 style="font-size: 15px; font-weight:700; margin: 10px 0 4px 0;">${esc.replace(/^##\s+/, "")}</h2>`);
        } else {
            out.push(`<div style="min-height: 18px; margin-bottom: 4px;">${esc}</div>`);
        }
    });

    closeAllLists();
    rdr.innerHTML = out.join("\n");
}

// Layout Renderers (Chips, Trees, Modals, Backlinks)
function renderTagAndAliasChips(item, isEditing) {
    const aliasEl = document.getElementById("aliases-list");
    aliasEl.innerHTML = (item.aliases || []).map((a, i) => `<span class="alias-chip"><span>${escapeHtml(a)}</span>${isEditing ? `<button class="remove-chip-btn" onclick="removeAliasChip(${i})">x</button>` : ''}</span>`).join('');

    const tagEl = document.getElementById("tags-list");
    tagEl.innerHTML = (item.tags || []).map((t, i) => `<span class="tag-chip" draggable="${isEditing}" ondragstart="handleTagDragStart(event, ${i})" ondragover="event.preventDefault()" ondrop="handleTagDrop(event, ${i})" onclick="document.getElementById('search-input').value='#${t}'; handleSearchInput();"><span>#${escapeHtml(t)}</span>${isEditing ? `<button class="remove-chip-btn" onclick="event.stopPropagation(); removeTagChip(${i})">x</button>` : ''}</span>`).join('');

    document.getElementById("add-alias-btn").classList.toggle("hidden", !isEditing);
    document.getElementById("add-tag-btn").classList.toggle("hidden", !isEditing);
}

function renderBreadcrumbs(item) {
    const el = document.getElementById("breadcrumbs");
    const path = []; let curr = item;
    while (curr) { path.unshift(curr); curr = state.data.items.find(i => i.id === curr.parentId); }
    el.innerHTML = `<span class="breadcrumb-item" onclick="navigateToId('${path[0].id}')">All Notes</span>` + path.map(p => ` <span style="color:var(--border-light)">></span> <span class="breadcrumb-item" onclick="navigateToId('${p.id}')">${escapeHtml(p.title)}</span>`).join('');
}

function renderSubitems(parent) {
    const kids = state.data.items.filter(i => i.parentId === parent.id).sort((a, b) => a.order - b.order);
    const sec = document.getElementById("subitems-section");
    if (!kids.length) return sec.classList.add("hidden");

    sec.classList.remove("hidden");
    document.getElementById("subitems-title").innerText = parent.type === "folder" ? "Folder Contents" : "Sub-Pages & Nested Items";
    document.getElementById("subitems-grid").innerHTML = kids.map(k => {
        const ic = k.type === 'folder' ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="${k.color || '#888'}" style="vertical-align: middle;"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>` : `[${k.icon || 'p'}]`;
        return `<div class="subitem-card" onclick="navigateToId('${k.id}')"><span>${ic}</span><span style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(k.title)}</span></div>`;
    }).join('');
}

function renderBacklinks(item) {
    const sec = document.getElementById("backlinks-section");
    if (!item || item.type !== 'page') return sec.classList.add("hidden");

    const t = (item.title || "").toLowerCase(); const a = (item.aliases || []).map(x => x.toLowerCase());
    if (!t && !a.length) return sec.classList.add("hidden");

    const links = state.data.items.filter(i => i.id !== item.id && (t && i.content?.toLowerCase().includes(t) || a.some(al => i.content?.toLowerCase().includes(al))));
    if (!links.length) return sec.classList.add("hidden");

    sec.classList.remove("hidden");
    document.getElementById("backlinks-grid").innerHTML = links.map(l => `<div class="subitem-card" onclick="navigateToId('${l.id}')"><span>[${l.icon || 'p'}]</span><span style="font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(l.title)}</span></div>`).join('');
}

// Minor Helpers
function navigateToId(id) { state.data.activeItemId = id; state.data.selectedItemIds.clear(); state.data.selectedItemIds.add(id); updateUserPresence(); renderTree(); renderActiveItem(); }
function navigateToPage(title) { const p = state.data.items.find(i => i.title.toLowerCase() === title.toLowerCase() || (i.aliases || []).some(a => a.toLowerCase() === title.toLowerCase())); if (p) navigateToId(p.id); else showToast(`Page "${title}" not found`); }
function updateStatsBar(txt) { const t = txt || ""; const w = t.trim() ? t.trim().split(/\s+/).length : 0; document.getElementById("stats-bar").innerText = `${w} words • ${t.length} chars • ${Math.max(1, Math.ceil(w / 200))} min read`; }
function showToast(m) { const t = document.getElementById("toast"); t.innerText = m; t.classList.remove("hidden"); setTimeout(() => t.classList.add("hidden"), 3000); }
function toggleCollapseAll() { state.data.expandedNodeIds.clear(); renderTree(); }
function handleSearchInput() { state.ui.searchQuery = document.getElementById("search-input").value; renderTree(); }

// Auth & Admin Actions
function toggleAuthMode() {
    state.auth.isRegisterMode = !state.auth.isRegisterMode;
    const registering = state.auth.isRegisterMode;

    document.getElementById("auth-modal-title").innerText = registering ? "Register" : "Sign In";
    document.getElementById("username-group").classList.toggle("hidden", !registering);
    document.getElementById("auth-submit-btn").innerText = registering ? "Register" : "Sign In";
    document.getElementById("auth-toggle-btn").innerText = registering ? "Switch to Sign In" : "Switch to Register";
    document.getElementById("auth-error").classList.add("hidden");
}

async function handleAuthSubmit(e) {
    e.preventDefault();
    const email = document.getElementById("auth-email").value.trim();
    const pass = document.getElementById("auth-password").value;
    const errEl = document.getElementById("auth-error");
    errEl.classList.add("hidden");

    try {
        if (state.auth.isRegisterMode) {
            const cred = await auth.createUserWithEmailAndPassword(email, pass);
            const snap = await db.collection("users").get();
            const isFirstUser = snap.empty;
            await db.collection("users").doc(cred.user.uid).set({
                email,
                displayName: document.getElementById("auth-username").value.trim() || email.split("@")[0],
                color: "#3b82f6",
                approved: isFirstUser,
                isAdmin: isFirstUser,
                createdAt: firebase.firestore.FieldValue.serverTimestamp()
            });
            showToast(isFirstUser ? "Registered! Admin granted." : "Registered! Pending greenlight.");
        } else {
            await auth.signInWithEmailAndPassword(email, pass);
            showToast("Signed in");
        }
        toggleModal("auth-modal", false);
    } catch (err) {
        errEl.innerText = err.message;
        errEl.classList.remove("hidden");
    }
}
function handleSignOut() { removeUserPresence(); auth.signOut(); hideProfileDropdown(); showToast("Signed out"); }

async function handleProfileSubmit(e) {
    e.preventDefault();
    if (!state.auth.user) return;
    await api.updateUser(state.auth.user.uid, { displayName: document.getElementById("profile-username").value.trim(), color: document.getElementById("profile-color-input").value });
    showToast("Profile updated"); toggleModal('profile-modal', false); updateUserPresence();
}
function setProfilePresetColor(hex) { document.getElementById("profile-color-input").value = hex; }

function renderAdminTable(users) {
    const tb = document.getElementById("admin-user-rows");
    if (!tb) return;

    if (!users || users.length === 0) {
        tb.innerHTML = `<tr><td colspan="5" style="text-align:center; color:#888;">No user accounts found in Firestore yet.</td></tr>`;
        return;
    }

    const canManage = Boolean(state.auth.profile?.isAdmin);

    tb.innerHTML = users.map(u => {
        const displayName = u.displayName || (u.email ? u.email.split("@")[0] : u.uid);
        const isApproved = Boolean(u.approved);
        const isAdmin = Boolean(u.isAdmin);
        const isSelf = state.auth.user && u.uid === state.auth.user.uid;

        return `
            <tr>
                <td><strong>${escapeHtml(displayName)}</strong></td>
                <td>${escapeHtml(u.email || u.uid)}</td>
                <td>${isAdmin ? "Admin" : "Player"}</td>
                <td>
                    <span class="status-badge ${isApproved ? "status-approved" : "status-pending"}">
                        ${isApproved ? "APPROVED" : "PENDING"}
                    </span>
                </td>
                <td style="display: flex; gap: 6px; flex-wrap: wrap;">
                    <button ${!canManage ? "disabled" : ""} onclick="toggleUserField('${escapeHtmlAttr(u.uid)}', 'approved', ${!isApproved})">
                        ${isApproved ? "Revoke Access" : "Approve"}
                    </button>
                    <button ${!canManage || isSelf ? "disabled" : ""} onclick="toggleUserField('${escapeHtmlAttr(u.uid)}', 'isAdmin', ${!isAdmin})">
                        ${isAdmin ? "Remove Admin" : "Make Admin"}
                    </button>
                </td>
            </tr>
        `;
    }).join("");
}

// Tree Drag & Drop Logic (Fully retained complex logic mappings)
function handleDragStart(e, id) { if (state.ui.currentMode !== "edit") return; state.drag.draggedItemId = id; state.drag.draggedTagIdx = null; e.dataTransfer.setData("text/plain", id); e.dataTransfer.effectAllowed = "move"; }
function handleDragOver(e, id) { if (state.ui.currentMode !== "edit" || state.drag.draggedItemId === id) return; e.preventDefault(); e.stopPropagation(); state.drag.dragOverTargetId = id; const tr = e.currentTarget; const rect = tr.getBoundingClientRect(); const y = e.clientY - rect.top; tr.classList.remove("drag-over-inside", "drag-over-above", "drag-over-below"); if (y < rect.height * 0.25) { state.drag.position = "above"; tr.classList.add("drag-over-above"); } else if (y > rect.height * 0.75) { state.drag.position = "below"; tr.classList.add("drag-over-below"); } else { state.drag.position = "inside"; tr.classList.add("drag-over-inside"); } }
function handleDragLeave(e, id) { e.preventDefault(); e.currentTarget.classList.remove("drag-over-inside", "drag-over-above", "drag-over-below"); }
function handleDragEnd() { state.drag.draggedItemId = null; state.drag.dragOverTargetId = null; document.querySelectorAll(".tree-row").forEach(el => el.classList.remove("drag-over-inside", "drag-over-above", "drag-over-below")); }
async function handleDrop(e, targetId) {
    if (state.ui.currentMode !== "edit" || !state.drag.draggedItemId) return handleDragEnd(); e.preventDefault(); e.stopPropagation();
    const toMove = state.data.selectedItemIds.has(state.drag.draggedItemId) ? Array.from(state.data.selectedItemIds) : [state.drag.draggedItemId];
    if (toMove.includes(targetId) || toMove.some(id => isDescendant(id, targetId))) { showToast("Invalid move"); return handleDragEnd(); }
    const target = state.data.items.find(i => i.id === targetId); if (!target) return handleDragEnd();

    let newParent = state.drag.position === "inside" ? targetId : target.parentId;
    let sibs = state.data.items.filter(i => i.parentId === newParent && !toMove.includes(i.id)).sort((a, b) => a.order - b.order);
    let insertIdx = state.drag.position === "inside" ? sibs.length : (sibs.findIndex(s => s.id === targetId) + (state.drag.position === "below" ? 1 : 0));
    if (insertIdx < 0) insertIdx = sibs.length;

    sibs.splice(insertIdx, 0, ...toMove.map(id => state.data.items.find(i => i.id === id)));
    const batch = db.batch();
    sibs.forEach((sib, idx) => batch.update(db.collection("pages").doc(sib.id), { parentId: newParent, order: idx }));
    await batch.commit(); if (state.drag.position === "inside") state.data.expandedNodeIds.add(targetId); handleDragEnd(); showToast("Moved items");
}
function handleRootDragOver(e) { if (state.ui.currentMode === "edit") e.preventDefault(); state.drag.position = "root"; }
async function handleRootDrop(e) {
    if (state.ui.currentMode !== "edit" || !state.drag.draggedItemId) return; e.preventDefault();
    const toMove = state.data.selectedItemIds.has(state.drag.draggedItemId) ? Array.from(state.data.selectedItemIds) : [state.drag.draggedItemId];
    const sibs = state.data.items.filter(i => i.parentId === null && !toMove.includes(i.id)).sort((a, b) => a.order - b.order);
    sibs.push(...toMove.map(id => state.data.items.find(i => i.id === id)));
    const batch = db.batch(); sibs.forEach((sib, idx) => batch.update(db.collection("pages").doc(sib.id), { parentId: null, order: idx }));
    await batch.commit(); handleDragEnd();
}
function isDescendant(pId, cId) { let curr = state.data.items.find(i => i.id === cId); while (curr && curr.parentId) { if (curr.parentId === pId) return true; curr = state.data.items.find(i => i.id === curr.parentId); } return false; }

// Remaining UI logic (Aliases, Tags, Commands) removed for brevity but structurally identical to originals.
// Simply copy your `commitNewAlias`, `applySlashCommand`, etc., into this file.

// --- Popups: Slash Commands & Wikilinks ---
function hideSlashPopup() {
    const popup = document.getElementById("slash-popup");
    if (popup) popup.classList.add("hidden");
}

function hideWikilinkPopup() {
    const popup = document.getElementById("wikilink-popup");
    if (popup) popup.classList.add("hidden");
}

function getDocsTextBeforeCaret(editorEl) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editorEl) return "";
    const range = sel.getRangeAt(0).cloneRange();
    range.collapse(true);
    range.setStart(editorEl, 0);
    return range.toString().replace(/\u00a0/g, " ");
}

function replaceDocsTextBeforeCaret(editorEl, regex, replacement) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editorEl) return;
    const fullText = getDocsTextBeforeCaret(editorEl);
    const match = fullText.match(regex);
    if (!match) return;

    const matchStartOffset = fullText.length - match[0].length;
    const caretOffset = fullText.length;

    // Walk text nodes to find exact start and end positions
    const walker = document.createTreeWalker(editorEl, NodeFilter.SHOW_TEXT);
    let running = 0;
    let startNode = null, startPos = 0, endNode = null, endPos = 0;

    while (walker.nextNode()) {
        const node = walker.currentNode;
        const len = node.nodeValue.length;
        if (!startNode && running + len >= matchStartOffset) {
            startNode = node;
            startPos = Math.max(0, matchStartOffset - running);
        }
        if (!endNode && running + len >= caretOffset) {
            endNode = node;
            endPos = Math.max(0, caretOffset - running);
            break;
        }
        running += len;
    }

    if (startNode && endNode) {
        const range = document.createRange();
        range.setStart(startNode, startPos);
        range.setEnd(endNode, endPos);
        range.deleteContents();
        const textNode = document.createTextNode(replacement);
        range.insertNode(textNode);

        const afterRange = document.createRange();
        afterRange.setStartAfter(textNode);
        afterRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(afterRange);
    }

    const updatedContent = getDocsLinesFromDom(editorEl).join("\n");
    savePageContentNow(updatedContent);
    const lineIdx = getActiveLineIndex(editorEl);
    renderDocsSurface(updatedContent, lineIdx);
}

function handleEditorKeyup(e) {
    if (!state.auth.profile?.approved || !state.data.activeItemId || state.ui.currentMode === "view") return;
    const editorEl = document.getElementById("live-editor");
    const slashPopup = document.getElementById("slash-popup");
    const wikiPopup = document.getElementById("wikilink-popup");
    if (!editorEl || !slashPopup || !wikiPopup) return;

    if (e.key === "Escape") {
        hideSlashPopup();
        hideWikilinkPopup();
        return;
    }

    const textBefore = getDocsTextBeforeCaret(editorEl);

    const slashMatch = textBefore.match(/(?:^|\s)(\/[a-zA-Z0-9]*)$/);
    if (slashMatch) {
        const query = slashMatch[1].toLowerCase();
        const matches = SLASH_COMMANDS.filter(c =>
            c.cmd.toLowerCase().startsWith(query) || c.label.toLowerCase().includes(query.slice(1))
        );
        hideWikilinkPopup();
        if (matches.length > 0) {
            slashPopup.innerHTML = matches.map(m =>
                `<div class="popup-item" onmousedown="event.preventDefault()" onclick="event.stopPropagation(); applySlashCommand('${escapeHtmlAttr(m.cmd)}')"><strong>${escapeHtml(m.cmd)}</strong> — ${escapeHtml(m.label)}</div>`
            ).join("");
            slashPopup.classList.remove("hidden");
            return;
        }
    }
    hideSlashPopup();

    const wikiMatch = textBefore.match(/\[\[([^\]]*)$/);
    if (wikiMatch) {
        const query = wikiMatch[1].trim().toLowerCase();
        const pages = state.data.items.filter(i =>
            i.type === "page" && (
                !query ||
                i.title.toLowerCase().includes(query) ||
                (i.aliases || []).some(a => a.toLowerCase().includes(query))
            )
        );
        if (pages.length > 0) {
            wikiPopup.innerHTML = pages.slice(0, 8).map(p =>
                `<div class="popup-item" onmousedown="event.preventDefault()" onclick="event.stopPropagation(); insertWikilink('${escapeHtmlAttr(p.title)}')">${escapeHtml(p.title)}</div>`
            ).join("");
            wikiPopup.classList.remove("hidden");
            return;
        }
    }
    hideWikilinkPopup();
}

function applySlashCommand(cmdStr) {
    const cmdObj = SLASH_COMMANDS.find(c => c.cmd === cmdStr);
    const editorEl = document.getElementById("live-editor");
    hideSlashPopup();
    if (!cmdObj || !editorEl) return;
    editorEl.focus();
    replaceDocsTextBeforeCaret(editorEl, /\/[a-zA-Z0-9]*$/, cmdObj.snippet);
}

function insertWikilink(title) {
    const editorEl = document.getElementById("live-editor");
    hideWikilinkPopup();
    if (!editorEl) return;
    editorEl.focus();
    replaceDocsTextBeforeCaret(editorEl, /\[\[[^\]]*$/, `[[${title}]]`);
}

// --- Aliases ---
function showAddAliasInput() {
    if (!state.auth.profile?.approved || !state.data.activeItemId) return;
    const btn = document.getElementById("add-alias-btn");
    const input = document.getElementById("add-alias-input");
    if (!input) return;
    if (btn) btn.classList.add("hidden");
    input.value = "";
    input.classList.remove("hidden");
    input.focus();
}

function handleAliasInputKey(e) {
    if (e.key === "Enter") {
        e.preventDefault();
        commitNewAlias();
    } else if (e.key === "Escape") {
        const btn = document.getElementById("add-alias-btn");
        const input = document.getElementById("add-alias-input");
        if (input) { input.value = ""; input.classList.add("hidden"); }
        if (btn) btn.classList.remove("hidden");
    }
}

async function commitNewAlias() {
    const btn = document.getElementById("add-alias-btn");
    const input = document.getElementById("add-alias-input");
    if (!input) return;

    const raw = input.value.trim();
    input.value = "";
    input.classList.add("hidden");
    if (btn) btn.classList.remove("hidden");

    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!raw || !item || !state.auth.profile?.approved) return;

    const nextAliases = Array.from(new Set([...(item.aliases || []), raw]));
    item.aliases = nextAliases;
    renderTagAndAliasChips(item, state.ui.currentMode === "edit");

    try {
        await api.updatePage(item.id, { aliases: nextAliases });
        showToast("Alias added");
    } catch (e) {
        showToast("Error saving alias");
    }
}

async function removeAliasChip(idx) {
    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!item || !state.auth.profile?.approved) return;

    const nextAliases = (item.aliases || []).filter((_, i) => i !== idx);
    item.aliases = nextAliases;
    renderTagAndAliasChips(item, state.ui.currentMode === "edit");

    try {
        await api.updatePage(item.id, { aliases: nextAliases });
    } catch (e) {
        showToast("Error removing alias");
    }
}

// --- Tags ---
function showAddTagInput() {
    if (!state.auth.profile?.approved || !state.data.activeItemId) return;
    const btn = document.getElementById("add-tag-btn");
    const input = document.getElementById("add-tag-input");
    if (!input) return;
    if (btn) btn.classList.add("hidden");
    input.value = "";
    input.classList.remove("hidden");
    input.focus();
    handleTagAutocomplete();
}

function handleTagAutocomplete() {
    const input = document.getElementById("add-tag-input");
    const popup = document.getElementById("tag-autocomplete-popup");
    if (!input || !popup) return;

    const query = input.value.trim().replace(/^#/, "").toLowerCase();
    const allTags = new Set();
    state.data.items.forEach(item => {
        (item.tags || []).forEach(t => allTags.add(t));
    });

    const suggestions = Array.from(allTags).filter(t => !query || t.toLowerCase().includes(query));
    if (suggestions.length === 0) {
        popup.classList.add("hidden");
        return;
    }

    popup.innerHTML = suggestions.slice(0, 8).map(tag =>
        `<div class="popup-item" onmousedown="event.preventDefault()" onclick="event.stopPropagation(); selectAutocompleteTag('${escapeHtmlAttr(tag)}')">#${escapeHtml(tag)}</div>`
    ).join("");
    popup.classList.remove("hidden");
}

function selectAutocompleteTag(tag) {
    const input = document.getElementById("add-tag-input");
    if (input) input.value = tag;
    commitNewTag();
}

function handleTagInputKey(e) {
    if (e.key === "Enter" || e.key === ",") {
        e.preventDefault();
        commitNewTag();
    } else if (e.key === "Escape") {
        const btn = document.getElementById("add-tag-btn");
        const input = document.getElementById("add-tag-input");
        const popup = document.getElementById("tag-autocomplete-popup");
        if (popup) popup.classList.add("hidden");
        if (input) { input.value = ""; input.classList.add("hidden"); }
        if (btn) btn.classList.remove("hidden");
    }
}

async function commitNewTag() {
    const btn = document.getElementById("add-tag-btn");
    const input = document.getElementById("add-tag-input");
    const popup = document.getElementById("tag-autocomplete-popup");
    if (!input) return;

    const cleanTag = input.value.trim().replace(/^#+/, "").replace(/\s+/g, "-");
    input.value = "";
    input.classList.add("hidden");
    if (popup) popup.classList.add("hidden");
    if (btn) btn.classList.remove("hidden");

    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!cleanTag || !item || !state.auth.profile?.approved) return;

    const nextTags = Array.from(new Set([...(item.tags || []), cleanTag]));
    item.tags = nextTags;
    renderTagAndAliasChips(item, state.ui.currentMode === "edit");

    try {
        await api.updatePage(item.id, { tags: nextTags });
        showToast(`Added #${cleanTag}`);
    } catch (e) {
        showToast("Error saving tag");
    }
}

async function removeTagChip(idx) {
    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!item || !state.auth.profile?.approved) return;

    const nextTags = (item.tags || []).filter((_, i) => i !== idx);
    item.tags = nextTags;
    renderTagAndAliasChips(item, state.ui.currentMode === "edit");

    try {
        await api.updatePage(item.id, { tags: nextTags });
    } catch (e) {
        showToast("Error removing tag");
    }
}

function handleTagDragStart(e, idx) {
    state.drag.draggedTagIdx = idx;
    state.drag.draggedItemId = null;
    e.dataTransfer.setData("text/plain", String(idx));
}

async function handleTagDrop(e, targetIdx) {
    e.preventDefault();
    const fromIdx = state.drag.draggedTagIdx;
    state.drag.draggedTagIdx = null;
    if (fromIdx === null || fromIdx === targetIdx) return;

    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!item || !state.auth.profile?.approved) return;

    const nextTags = [...(item.tags || [])];
    const [moved] = nextTags.splice(fromIdx, 1);
    nextTags.splice(targetIdx, 0, moved);
    item.tags = nextTags;
    renderTagAndAliasChips(item, state.ui.currentMode === "edit");

    try {
        await api.updatePage(item.id, { tags: nextTags });
    } catch (e) {
        showToast("Error reordering tags");
    }
}

// --- Checklist & Page Reference Helpers ---
async function toggleChecklistLine(lineIdx, markChecked) {
    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!item || !state.auth.profile?.approved) return;

    const lines = (item.content || "").split("\n");
    if (lineIdx < 0 || lineIdx >= lines.length) return;

    lines[lineIdx] = markChecked
        ? lines[lineIdx].replace(/\[ \]/, "[x]")
        : lines[lineIdx].replace(/\[x\]/i, "[ ]");

    const updatedContent = lines.join("\n");
    item.content = updatedContent;
    renderFormattedView(updatedContent);

    try {
        await api.updatePage(item.id, { content: updatedContent });
    } catch (e) {
        showToast("Error updating checklist");
    }
}

function handleRefAutocomplete() {
    const input = document.getElementById("ref-target-input");
    const popup = document.getElementById("ref-autocomplete-popup");
    if (!input || !popup) return;

    const query = input.value.trim().toLowerCase();
    state.data.refTargetPageId = null;

    const pages = state.data.items.filter(i =>
        i.type === "page" && (!query || i.title.toLowerCase().includes(query))
    );
    if (pages.length === 0) {
        popup.classList.add("hidden");
        return;
    }

    popup.innerHTML = pages.slice(0, 8).map(p =>
        `<div class="popup-item" onclick="selectRefTarget('${escapeHtmlAttr(p.id)}', '${escapeHtmlAttr(p.title)}')">${escapeHtml(p.title)}</div>`
    ).join("");
    popup.classList.remove("hidden");
}

function selectRefTarget(id, title) {
    state.data.refTargetPageId = id;
    const input = document.getElementById("ref-target-input");
    const popup = document.getElementById("ref-autocomplete-popup");
    if (input) input.value = title;
    if (popup) popup.classList.add("hidden");
}

async function savePageReference() {
    if (!state.auth.profile?.approved) return showToast("Account pending approval.");
    const targetInput = document.getElementById("ref-target-input");
    const aliasInput = document.getElementById("ref-alias-input");
    const targetTitle = targetInput ? targetInput.value.trim() : "";
    const targetPage = state.data.items.find(i => i.id === state.data.refTargetPageId) ||
        state.data.items.find(i => i.type === "page" && i.title.toLowerCase() === targetTitle.toLowerCase());

    if (!targetPage) return showToast("Select a valid target page.");

    const parentId = state.ui.modalTargetId || null;
    const siblings = state.data.items.filter(i => i.parentId === parentId);
    const order = siblings.length > 0 ? Math.max(...siblings.map(s => s.order)) + 1 : 0;
    const shortcutTitle = (aliasInput && aliasInput.value.trim()) ? aliasInput.value.trim() : targetPage.title;

    try {
        await api.addPage({
            title: shortcutTitle,
            content: "",
            tags: [],
            aliases: [],
            type: "shortcut",
            icon: "↗",
            color: targetPage.color || null,
            parentId,
            order,
            targetId: targetPage.id
        });
        if (parentId) state.data.expandedNodeIds.add(parentId);
        toggleModal("reference-modal", false);
        showToast("Page reference created");
    } catch (e) {
        showToast("Error creating reference");
    }
}

function getActiveLineIndex(editorEl) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editorEl) return 0;

    let node = sel.anchorNode;
    while (node && node !== editorEl) {
        if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.dataset && node.dataset.lineIdx !== undefined) {
                return Number(node.dataset.lineIdx);
            }
            if (node.dataset && node.dataset.codeBlock === "true") {
                const allCodeBlocks = Array.from(editorEl.querySelectorAll('[data-code-block="true"]'));
                const blockOrdinal = allCodeBlocks.indexOf(node);
                const parsedBlocks = parseContentBlocks(serializeEditorToMarkdown(editorEl))
                    .filter(b => b.type === "code");
                const matched = parsedBlocks[blockOrdinal];
                return matched ? matched.startLineIdx + 1 : 0;
            }
        }
        node = node.parentNode;
    }

    // Fallback when selection anchor is directly on editorEl or an untagged child node:
    // count how many serialized lines precede the caret range
    const range = sel.getRangeAt(0).cloneRange();
    range.collapse(true);
    const beforeRange = document.createRange();
    beforeRange.setStart(editorEl, 0);
    beforeRange.setEnd(range.startContainer, range.startOffset);

    const tempContainer = document.createElement("div");
    tempContainer.appendChild(beforeRange.cloneContents());
    const textBefore = tempContainer.innerText.replace(/\u00a0/g, " ").replace(/\u200b/g, "");
    return Math.max(0, textBefore.split("\n").length - 1);
}

function serializeDocsSurface(editorEl) {
    const lineEls = Array.from(editorEl.querySelectorAll("[data-line-idx]"))
        .sort((a, b) => Number(a.dataset.lineIdx) - Number(b.dataset.lineIdx));
    if (lineEls.length > 0) {
        return lineEls.map(el => (el.dataset.raw !== undefined ? el.dataset.raw : el.innerText)).join("\n");
    }
    return editorEl.innerText.replace(/\u00a0/g, " ");
}

function getLineTextWithoutSublists(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll("ul").forEach(sub => sub.remove());
    clone.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
    clone.querySelectorAll("div, p").forEach(block => {
        if (block.previousSibling) block.prepend("\n");
    });
    return (clone.textContent || "").replace(/\u00a0/g, " ").replace(/\n+$/, "");
}

function getDocsLinesFromDom(editorEl) {
    if (!editorEl) return [""];
    return serializeEditorToMarkdown(editorEl).split("\n");
}

function isMarkdownElementLine(line) {
    if (!line) return false;
    const normalized = line.replace(/\t/g, "  ");
    return (
        /^( *)>([a-zA-Z0-9_-]*)(?: +.*)?$/.test(normalized) ||
        /^( *)[-*+](?: +.*)?$/.test(normalized) ||
        /^\s*(-|\*|\d+\.)?\s*\[[ xX]\](?: +.*)?$/.test(normalized) ||
        /^#{1,2}(?: +.*)?$/.test(normalized)
    );
}

function handleDocsEditorInput() {
    if (!state.auth.profile?.approved || !state.data.activeItemId || state.ui.currentMode === "view") return;
    const editorEl = document.getElementById("live-editor");
    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!editorEl || !item) return;

    const nextContent = serializeEditorToMarkdown(editorEl);
    savePageContentNow(nextContent);

    // If the entire editor content was cleared, re-initialize the surface and place cursor at line 0
    if (nextContent.trim() === "" && !nextContent.includes("\n")) {
        const hasStructuredLine = Boolean(editorEl.querySelector("[data-line-idx]"));
        if (!hasStructuredLine || editorEl.children.length !== 1) {
            renderDocsSurface("", 0);
            return;
        }
    }

    const selAnchor = window.getSelection()?.anchorNode;
    const activeCodeBlock = selAnchor && selAnchor.nodeType === Node.ELEMENT_NODE
        ? selAnchor.closest('[data-code-block="true"]')
        : selAnchor?.parentElement?.closest('[data-code-block="true"]');

    // Inside a code block: only re-render if a line is literally "<" (closing fence)
    if (activeCodeBlock) {
        const codeEl = activeCodeBlock.querySelector("code");
        const rawCode = extractCodeElementText(codeEl);
        const codeLines = rawCode.split("\n");
        const closeLineIdx = codeLines.findIndex(l => l === "<");

        if (closeLineIdx >= 0) {
            const startLine = Number(activeCodeBlock.dataset.startLine);
            const endLine = Number(activeCodeBlock.dataset.endLine);
            const lang = activeCodeBlock.dataset.lang || "";
            const keptLines = codeLines.slice(0, closeLineIdx);
            const docLines = item.content.split("\n");
            const replacement = [
                ">" + lang,
                ...keptLines,
                "<",
                ""
            ];
            docLines.splice(startLine, endLine - startLine + 1, ...replacement);
            const closedContent = docLines.join("\n");
            savePageContentNow(closedContent);
            renderDocsSurface(closedContent, startLine + replacement.length - 1);
        }
        return;
    }

    const lines = nextContent.split("\n");
    let lineIdx = getActiveLineIndex(editorEl);
    if (lineIdx < 0 || lineIdx >= lines.length) lineIdx = lines.length - 1;

    // Find the line element directly under the caret as a reliable fallback for lineIdx
    let anchorNode = selAnchor;
    let caretLineEl = null;
    while (anchorNode && anchorNode !== editorEl) {
        if (anchorNode.nodeType === Node.ELEMENT_NODE && anchorNode.dataset && anchorNode.dataset.lineIdx !== undefined) {
            caretLineEl = anchorNode;
            break;
        }
        anchorNode = anchorNode.parentNode;
    }

    // If caret is on a newly typed bare node directly inside editorEl, find the matching line from the bottom
    let resolvedLineIdx = caretLineEl ? Number(caretLineEl.dataset.lineIdx) : lineIdx;
    if (!caretLineEl && selAnchor === editorEl) {
        for (let i = lines.length - 1; i >= 0; i--) {
            if (/^( *)>([a-zA-Z0-9_-]*)(?: +.*)?$/.test(lines[i]) || /^( *)[-*+] ?$/.test(lines[i].replace(/\t/g, "  "))) {
                resolvedLineIdx = i;
                break;
            }
        }
    }

    // Open a code block when typing ">" / "> " / ">lang" / "> Test" on a non-block line
    const openPattern = /^\s*>([a-zA-Z0-9_-]*)(?: +(.*))?$/;
    const existingBlocks = parseContentBlocks(item.content || "").filter(b => b.type === "code");
    const existingOpeners = new Set(existingBlocks.map(b => b.startLineIdx));

    // Read text directly from the caret's immediate line container if available
    let directCaretLineText = "";
    if (caretLineEl) {
        directCaretLineText = getLineTextWithoutSublists(caretLineEl);
    } else if (selAnchor && selAnchor !== editorEl) {
        let topChild = selAnchor.nodeType === Node.ELEMENT_NODE ? selAnchor : selAnchor.parentElement;
        while (topChild && topChild.parentElement && topChild.parentElement !== editorEl) {
            topChild = topChild.parentElement;
        }
        if (topChild && topChild.parentElement === editorEl && !topChild.matches?.('[data-code-block="true"]')) {
            directCaretLineText = getLineTextWithoutSublists(topChild);
        }
    }
//
    let openTargetIdx = -1;
    if (
        resolvedLineIdx >= 0 &&
        resolvedLineIdx < lines.length &&
        !existingOpeners.has(resolvedLineIdx) &&
        openPattern.test(lines[resolvedLineIdx])
    ) {
        openTargetIdx = resolvedLineIdx;
    } else if (directCaretLineText && openPattern.test(directCaretLineText)) {
        for (let i = lines.length - 1; i >= 0; i--) {
            if (!existingOpeners.has(i) && lines[i].trim() === directCaretLineText.trim() && openPattern.test(lines[i])) {
                openTargetIdx = i;
                break;
            }
        }
    } else {
        for (let i = lines.length - 1; i >= 0; i--) {
            if (!existingOpeners.has(i) && openPattern.test(lines[i])) {
                const nextLineIsClose = i + 2 < lines.length && /^<\s*$/.test(lines[i + 2]);
                if (!nextLineIsClose) {
                    openTargetIdx = i;
                    break;
                }
            }
        }
    }

    if (openTargetIdx >= 0) {
        const sourceLine = (directCaretLineText && openPattern.test(directCaretLineText))
            ? directCaretLineText
            : lines[openTargetIdx];
        const m = sourceLine.match(openPattern);
        const lang = m[1] || "";
        const initialCode = m[2] || "";
        lines.splice(openTargetIdx, 1, `>${lang}`, initialCode, "<");
        const blockContent = lines.join("\n");
        savePageContentNow(blockContent);
        renderDocsSurface(blockContent, openTargetIdx + 1);
        return;
    }

    const activeLineEl = caretLineEl || (resolvedLineIdx >= 0 ? editorEl.querySelector(`[data-line-idx="${resolvedLineIdx}"]`) : null);
    const currentLineText = resolvedLineIdx >= 0 && resolvedLineIdx < lines.length
        ? (lines[resolvedLineIdx] || "")
        : (activeLineEl ? getLineTextWithoutSublists(activeLineEl) : "");
    const normalizedLineText = currentLineText.replace(/\t/g, "  ");

    const isHeadingLine = /^#{1,2}(?: +.*)?$/.test(normalizedLineText);
    const isJustPrefix =
        /^( *)[-*+] ?$/.test(normalizedLineText) ||
        /^\s*(-|\*|\d+\.)?\s*\[[ xX]\] ?$/.test(normalizedLineText) ||
        /^#{1,2} ?$/.test(normalizedLineText);
    const isUnrenderedMarkdown = Boolean(
        activeLineEl && (
            (activeLineEl.tagName !== "LI" && /^( *)[-*+] +/.test(normalizedLineText)) ||
            (activeLineEl.tagName !== "H1" && /^# +/.test(normalizedLineText)) ||
            (activeLineEl.tagName !== "H2" && /^## +/.test(normalizedLineText))
        )
    );

    if (resolvedLineIdx >= 0 && (isJustPrefix || isUnrenderedMarkdown || isHeadingLine)) {
        renderDocsSurface(nextContent, resolvedLineIdx);
    }
}

function handleDocsEditorKeydown(e) {
    if (!state.auth.profile?.approved || !state.data.activeItemId || state.ui.currentMode === "view") return;
    const editorEl = document.getElementById("live-editor");
    const item = state.data.items.find(i => i.id === state.data.activeItemId);
    if (!editorEl || !item) return;

    const lines = getDocsLinesFromDom(editorEl);
    let lineIdx = getActiveLineIndex(editorEl);
    if (lineIdx < 0 || lineIdx >= lines.length) lineIdx = lines.length - 1;
    const currentLine = lines[lineIdx] ?? "";
    const isMod = e.ctrlKey || e.metaKey;

    // Client-side Undo (Ctrl/Cmd+Z) and Redo (Ctrl/Cmd+Shift+Z or Ctrl+Y)
    if (isMod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        applyClientHistoryStep(e.shiftKey ? "redo" : "undo");
        return;
    }
    if (isMod && !e.shiftKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        applyClientHistoryStep("redo");
        return;
    }

    const selAnchor = window.getSelection()?.anchorNode;
    const codeBlockEl = selAnchor && selAnchor.nodeType === Node.ELEMENT_NODE
        ? selAnchor.closest('[data-code-block="true"]')
        : selAnchor?.parentElement?.closest('[data-code-block="true"]');

    // Shift + Enter: insert a newline and move cursor to the new line below
    if (e.key === "Enter" && e.shiftKey) {
        e.preventDefault();
        if (codeBlockEl) {
            const codeEl = codeBlockEl.querySelector("code");
            const sel = window.getSelection();
            if (codeEl && sel && sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                range.deleteContents();
                const br = document.createElement("br");
                const spacer = document.createTextNode("\u200b");
                range.insertNode(br);
                br.after(spacer);

                const caretRange = document.createRange();
                caretRange.setStart(spacer, spacer.length);
                caretRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(caretRange);

                const updated = serializeEditorToMarkdown(editorEl).replace(/\u200b/g, "");
                savePageContentNow(updated);
            }
            return;
        }

        lines[lineIdx] = `${currentLine}\n`;
        const updated = lines.join("\n");
        savePageContentNow(updated);
        renderDocsSurface(updated, lineIdx);

        // Place caret right after the newly inserted <br> on the new line
        requestAnimationFrame(() => {
            const target = editorEl.querySelector(`[data-line-idx="${lineIdx}"]`);
            const sel = window.getSelection();
            if (!target || !sel) return;
            const brs = target.querySelectorAll("br");
            const lastBr = brs[brs.length - 1];
            const range = document.createRange();
            if (lastBr && lastBr.parentNode) {
                range.setStartAfter(lastBr);
            } else {
                range.setStart(target, target.childNodes.length);
            }
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
        });
        return;
    }

    // Tab / Shift+Tab: indent or outdent
    const MAX_INDENT_LEVEL = 8;
    const INDENT_UNIT = "  "; // 2 spaces per indent level -> max 16 leading spaces

    if (e.key === "Tab") {
        e.preventDefault();
        const leadingSpacesMatch = currentLine.match(/^( *)/);
        const leadingSpaces = leadingSpacesMatch ? leadingSpacesMatch[1].length : 0;
        const currentLevel = Math.floor(leadingSpaces / INDENT_UNIT.length);

        if (!e.shiftKey) {
            if (currentLevel < MAX_INDENT_LEVEL) {
                lines[lineIdx] = INDENT_UNIT + currentLine;
            }
        } else {
            const spacesToRemove = Math.min(INDENT_UNIT.length, leadingSpaces);
            lines[lineIdx] = currentLine.slice(spacesToRemove);
        }

        const updated = lines.join("\n");
        const activeLineEl = editorEl.querySelector(`[data-line-idx="${lineIdx}"]`);
        if (activeLineEl) {
            activeLineEl.dataset.raw = lines[lineIdx];
        }
        savePageContentNow(updated);
        renderDocsSurface(updated, lineIdx);
        return;
    }

    if (codeBlockEl && e.key === "Enter" && !e.shiftKey) {
        const codeEl = codeBlockEl.querySelector("code");
        const sel = window.getSelection();
        if (codeEl && sel && sel.rangeCount > 0) {
            const rawCode = extractCodeElementText(codeEl);
            const codeLines = rawCode.split("\n");
            const lastLineIdx = codeLines.length - 1;
            const lastLineIsEmpty = codeLines[lastLineIdx] === "";

            // Check whether the caret is at the end of the last line of <code>
            const rangeAfterCaret = sel.getRangeAt(0).cloneRange();
            rangeAfterCaret.setEnd(codeEl, codeEl.childNodes.length);
            const textAfterCaret = extractCodeElementText(rangeAfterCaret.cloneContents().appendChild ? (() => {
                const wrapper = document.createElement("code");
                wrapper.appendChild(rangeAfterCaret.cloneContents());
                return wrapper;
            })() : codeEl);
            const isOnLastLine = textAfterCaret.trim() === "";

            if (isOnLastLine && lastLineIsEmpty) {
                e.preventDefault();
                // Remove the trailing empty line created by the first Enter
                const keptInner = codeLines.slice(0, -1);
                const lang = codeBlockEl.dataset.lang || "";

                // Find this exact code block's index among rendered code blocks in the editor
                const allCodeBlocks = Array.from(editorEl.querySelectorAll('[data-code-block="true"]'));
                const blockOrdinal = allCodeBlocks.indexOf(codeBlockEl);

                const currentDocLines = serializeEditorToMarkdown(editorEl).split("\n");
                const parsedBlocks = parseContentBlocks(currentDocLines.join("\n"));
                const targetParsedBlock = parsedBlocks.filter(b => b.type === "code")[blockOrdinal];

                const startLine = targetParsedBlock ? targetParsedBlock.startLineIdx : (Number(codeBlockEl.dataset.startLine) || 0);
                const endLine = targetParsedBlock ? targetParsedBlock.endLineIdx : (Number(codeBlockEl.dataset.endLine) || startLine);

                const blockLines = [">" + lang, ...keptInner, "<", ""];
                const replaceCount = Math.max(1, endLine - startLine + 1);
                currentDocLines.splice(startLine, replaceCount, ...blockLines);

                const updated = currentDocLines.join("\n");
                const lineBelowBlockIdx = startLine + blockLines.length - 1;
                savePageContentNow(updated);
                renderDocsSurface(updated, lineBelowBlockIdx);
                return;
            }
        }
        return;
    }

    // Enter outside a code block
    if (e.key === "Enter" && !e.shiftKey && !codeBlockEl) {
        const emptyBullet = currentLine.match(/^( *)([-*+])\s*$/);
        if (emptyBullet) {
            e.preventDefault();
            lines[lineIdx] = emptyBullet[1];
            const updated = lines.join("\n");
            savePageContentNow(updated);
            renderDocsSurface(updated, lineIdx);
            return;
        }

        const activeBullet = currentLine.match(/^( *)([-*+])\s+(.*)$/);
        if (activeBullet) {
            e.preventDefault();
            lines[lineIdx] = currentLine;
            lines.splice(lineIdx + 1, 0, `${activeBullet[1]}${activeBullet[2]} `);
            const updated = lines.join("\n");
            savePageContentNow(updated);
            renderDocsSurface(updated, lineIdx + 1);
            return;
        }

        // Normal line: let the browser insert the newline natively, then sync
        const prevLineTrimmed = currentLine.replace(/\t/g, "  ").trimStart();
        const shouldCheckRender =
            /^(>|[-*+]\s|#{1,2}\s|-\s*\[[ xX]\]\s)/.test(prevLineTrimmed);

        setTimeout(() => {
            if (state.ui.currentMode !== "edit") return;
            const latest = serializeEditorToMarkdown(editorEl);
            savePageContentNow(latest);
            if (shouldCheckRender) {
                const latestLines = latest.split("\n");
                const nextIdx = Math.min(latestLines.length - 1, lineIdx + 1);
                if (isMarkdownElementLine(latestLines[nextIdx]) || isMarkdownElementLine(latestLines[lineIdx])) {
                    renderDocsSurface(latest, nextIdx);
                }
            }
        }, 0);
        return;
    }

    // Backspace on an empty bullet line
    if (e.key === "Backspace" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const emptyBullet = currentLine.match(/^( *)([-*+])\s*$/);
        if (emptyBullet) {
            e.preventDefault();
            lines[lineIdx] = emptyBullet[1];
            const updated = lines.join("\n");
            savePageContentNow(updated);
            renderDocsSurface(updated, lineIdx);
            return;
        }
    }

    // Re-initialize surface if Backspace/Delete leaves the editor completely empty
    if ((e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.metaKey) {
        setTimeout(() => {
            if (state.ui.currentMode !== "edit") return;
            const currentSerialized = serializeEditorToMarkdown(editorEl);
            if (currentSerialized === "") {
                renderDocsSurface("", 0);
            }
        }, 0);
    }
}

function renderDocsSurface(content, activeLineIdx = -1) {
    const editorEl = document.getElementById("live-editor");
    if (!editorEl) return;

    const blocks = parseContentBlocks(content || "");
    const formatInline = (text) =>
    escapeHtml(text)
        .replace(/\n/g, "<br>")
        .replace(
            /\[\[(.*?)\]\]/g,
            (_, p) => `<span class="wiki-link" contenteditable="false" onclick="event.stopPropagation(); navigateToPage('${escapeHtmlAttr(p.trim())}')">[[${p.trim()}]]</span>`
        );

    const out = [];
    const listStack = [];

    const closeListsAboveIndent = (targetIndent) => {
        while (listStack.length > 0 && listStack[listStack.length - 1].indent > targetIndent) {
            const top = listStack.pop();
            out.push("</ul>");
            if (top.hasSublist) out.push("</li>");
        }
    };

    const closeAllLists = () => closeListsAboveIndent(-1);

    blocks.forEach((block) => {
        if (block.type === "code") {
            closeAllLists();
            out.push(renderCodeBlockHtml(block, true));
            return;
        }

        const line = block.text;
        const idx = block.lineIdx;

        if (/^\s*(-|\*|\d+\.)?\s*\[ \]/.test(line)) {
            closeAllLists();
            const body = formatInline(line.replace(/^\s*(-|\*|\d+\.)?\s*\[ \]\s*/, ""));
            out.push(`<div class="checklist-row" data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}"><input type="checkbox" onchange="toggleChecklistLine(${idx}, true)" /> <span>${body}</span></div>`);
            return;
        }
        if (/^\s*(-|\*|\d+\.)?\s*\[x\]/i.test(line)) {
            closeAllLists();
            const body = formatInline(line.replace(/^\s*(-|\*|\d+\.)?\s*\[x\]\s*/i, ""));
            out.push(`<div class="checklist-row checked" data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}"><input type="checkbox" checked onchange="toggleChecklistLine(${idx}, false)" /> <del style="color:#888;">${body}</del></div>`);
            return;
        }

        const bulletMatch = line.replace(/\t/g, "  ").match(/^( *)([-*+])(?: +(.*))?$/);
        if (bulletMatch) {
            const indent = bulletMatch[1].length;
            const rawBody = bulletMatch[3] || "";
            const itemHtml = rawBody ? formatInline(rawBody) : "<br>";

            if (listStack.length === 0) {
                out.push('<ul class="wiki-bullet-list">');
                listStack.push({ indent, hasSublist: false });
                out.push(`<li data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}">${itemHtml}</li>`);
                return;
            }

            const top = listStack[listStack.length - 1];
            if (indent > top.indent) {
                const prevLiIdx = out.lastIndexOf("</li>");
                if (prevLiIdx !== -1) out.splice(prevLiIdx, 1);
                top.hasSublist = true;
                out.push('<ul class="wiki-bullet-list wiki-sublist">');
                listStack.push({ indent, hasSublist: false });
                out.push(`<li data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}">${itemHtml}</li>`);
            } else if (indent < top.indent) {
                closeListsAboveIndent(indent);
                out.push(`<li data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}">${itemHtml}</li>`);
            } else {
                out.push(`<li data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}">${itemHtml}</li>`);
            }
            return;
        }

        closeAllLists();

        const esc = formatInline(line);
        if (/^#\s+(.*)/.test(line)) {
            out.push(`<h1 data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}" style="font-size: 18px; font-weight:700; margin: 12px 0 6px 0; border-bottom: 1px solid #eee; padding-bottom: 4px;">${esc.replace(/^#\s+/, "")}</h1>`);
        } else if (/^##\s+(.*)/.test(line)) {
            out.push(`<h2 data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}" style="font-size: 15px; font-weight:700; margin: 10px 0 4px 0;">${esc.replace(/^##\s+/, "")}</h2>`);
        } else {
            out.push(`<div data-line-idx="${idx}" data-raw="${escapeHtmlAttr(line)}" style="min-height: 18px; margin-bottom: 4px;">${esc || "<br>"}</div>`);
        }
    });

    closeAllLists();
    editorEl.innerHTML = out.join("\n") || '<div data-line-idx="0" data-raw=""><br></div>';

    if (activeLineIdx >= 0) {
        let target = editorEl.querySelector(`[data-line-idx="${activeLineIdx}"]`);
        let isCodeTarget = false;

        if (!target) {
            const codeBlock = Array.from(editorEl.querySelectorAll('[data-code-block="true"]')).find(el => {
                const start = Number(el.dataset.startLine);
                const end = Number(el.dataset.endLine);
                return activeLineIdx > start && activeLineIdx < end;
            });
            if (codeBlock) {
                target = codeBlock.querySelector("code") || codeBlock;
                isCodeTarget = true;
            }
        }

        if (target) {
            if (typeof editorEl.focus === "function") {
                editorEl.focus({ preventScroll: true });
            }
            if (isCodeTarget && typeof target.focus === "function") {
                target.focus({ preventScroll: true });
            }
            const range = document.createRange();
            range.selectNodeContents(target);
            range.collapse(false);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
        }
    }
}

function handleDocsEditorClick(e) {
    if (!state.auth.profile?.approved || !state.data.activeItemId || state.ui.currentMode === "view") return;
    if (e.target.closest(".wiki-link") || e.target.tagName === "INPUT") return;
}

function isCaretAtStartOfLineText(editorEl, lineIdx, lineText) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !editorEl) return false;
    const lineEl = editorEl.querySelector(`[data-line-idx="${lineIdx}"]`);
    if (!lineEl) return false;

    const clone = lineEl.cloneNode(true);
    clone.querySelectorAll("ul").forEach(sub => sub.remove());
    const fullLineText = (clone.innerText || "").replace(/\u00a0/g, " ").replace(/\n+$/, "");

    const beforeRange = sel.getRangeAt(0).cloneRange();
    beforeRange.collapse(true);
    beforeRange.setStart(lineEl, 0);
    const beforeLen = beforeRange.toString().replace(/\u00a0/g, " ").length;

    const markerMatch = lineText.match(/^( *[-*+] +)/);
    const markerLen = markerMatch ? markerMatch[1].length : 0;
    return beforeLen <= markerLen || beforeLen >= fullLineText.length;
}

function handleEditorKeyup(e) {
    if (!state.auth.profile?.approved || !state.data.activeItemId || state.ui.currentMode === "view") return;
    const editorEl = document.getElementById("live-editor");
    const slashPopup = document.getElementById("slash-popup");
    const wikiPopup = document.getElementById("wikilink-popup");
    if (!editorEl || !slashPopup || !wikiPopup) return;

    if (e.key === "Escape") {
        hideSlashPopup();
        hideWikilinkPopup();
        const item = state.data.items.find(i => i.id === state.data.activeItemId);
        if (item) renderDocsSurface(item.content || "", -1);
        return;
    }

    const textBefore = getDocsTextBeforeCaret(editorEl);//

    const slashMatch = textBefore.match(/(?:^|\s)(\/[a-zA-Z0-9]*)$/);
    if (slashMatch) {
        const query = slashMatch[1].toLowerCase();
        const matches = SLASH_COMMANDS.filter(c =>
            c.cmd.toLowerCase().startsWith(query) || c.label.toLowerCase().includes(query.slice(1))
        );
        hideWikilinkPopup();
        if (matches.length > 0) {
            slashPopup.innerHTML = matches.map(m =>
                `<div class="popup-menu-item" onmousedown="event.preventDefault()" onclick="event.stopPropagation(); applySlashCommand('${escapeHtmlAttr(m.cmd)}')"><strong>${escapeHtml(m.cmd)}</strong> <span>${escapeHtml(m.label)}</span></div>`
            ).join("");
            slashPopup.classList.remove("hidden");
            return;
        }
    }
    hideSlashPopup();

    const wikiMatch = textBefore.match(/\[\[([^\]]*)$/);
    if (wikiMatch) {
        const query = wikiMatch[1].trim().toLowerCase();
        const pages = state.data.items.filter(i =>
            i.type === "page" && (
                !query ||
                i.title.toLowerCase().includes(query) ||
                (i.aliases || []).some(a => a.toLowerCase().includes(query))
            )
        );
        if (pages.length > 0) {
            wikiPopup.innerHTML = pages.slice(0, 8).map(p =>
                `<div class="popup-menu-item" onmousedown="event.preventDefault()" onclick="event.stopPropagation(); insertWikilink('${escapeHtmlAttr(p.title)}')">${escapeHtml(p.title)}</div>`
            ).join("");
            wikiPopup.classList.remove("hidden");
            return;
        }
    }
    hideWikilinkPopup();
}
